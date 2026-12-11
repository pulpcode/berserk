import type { DraftAuthoringIntent } from './useComposerSelections';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, MessageSquare, RefreshCw } from 'lucide-react';
import type { CapabilityManagementCatalog, ExpertDraft, ExpertDraftContent, ExpertImpact, ExpertPublication, ExpertUsePolicy, ExpertValidation, ManagedExpertDetail, ManagedExpertSummary } from '../contracts/capability-management';
import { useApi } from './api';
import { Panel } from './Resources';
import { LoadingIndicator } from './LoadingIndicator';
import { sessionAction } from './session-action';
import { ExpertDefaultSettings } from './ExpertDefaults';
import type { CapabilityAdminSummary, ExpertSummary } from '../contracts/capabilities';
import { DelegationSummary, ExpertModeBadge, ExpertModeFields, ExpertTeamFields, ToolTier } from './ExpertDelegation';
import { ExpertTrial } from './ExpertTrial';
import './capability-management.css';

export type ExpertTab = 'edit' | 'policy' | 'publish' | 'trial' | 'history' | 'lifecycle';

const root = '/api/admin/capabilities/experts';
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请核对状态后再试。';
const stateLabel = (expert: ManagedExpertSummary) => expert.archived ? '已归档' : expert.state === 'disabled' ? '已停用' : expert.state === 'banned' ? '受限制' : expert.currentRevisionId ? '已发布' : '草稿';
const stateTone = (expert: ManagedExpertSummary) => expert.archived ? 'archived' : expert.state === 'disabled' ? 'disabled' : expert.state === 'banned' ? 'banned' : expert.currentRevisionId ? 'published' : 'draft';
const auditLabels: Record<string, string> = {
  created: '创建草稿',
  draft_saved: '保存草稿',
  authoring_saved: '对话保存草稿',
  history_to_draft: '历史恢复为草稿',
  validated: '检查配置',
  published: '发布版本',
  policy_changed: '更新使用范围',
  disable: '普通停用',
  enable: '恢复启用',
  archive: '归档',
  trial_prepared: '准备试用',
  trial_started: '发起试用',
  trial_result: '记录试用结果',
  trial_confirmed: '确认试用',
  default_changed: '更新默认专家',
};

function initialDraftContent(): ExpertDraftContent {
  return { name: '', description: '', instructions: '', skillIds: [], allowedTools: [], modes: ['interactive'] };
}

export function ExpertCreation({ close, created }: { close: () => void; created: (value: ManagedExpertDetail) => void }) {
  const { api, storageKey } = useApi();
  const [content, setContent] = useState<ExpertDraftContent>(initialDraftContent);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.getAttribute('aria-label') === '关闭面板') {
        nameRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const canSubmit = Boolean(content.name.trim() && content.description.trim() && content.instructions.trim());
  async function submit() {
    if (pending.current || !canSubmit) return;
    pending.current = true; setWorking(true); setError('');
    const payload = { content };
    const action = sessionAction(storageKey('expert-management:create-draft'), payload);
    try {
      const value = await api<ManagedExpertDetail>(root, { ...payload, clientActionId: action.id });
      action.complete();
      created(value);
    } catch (err) { setError(message(err)); }
    finally { pending.current = false; setWorking(false); }
  }
  return <Panel title="创建专家" className="expert-create-panel" close={() => { if (!pending.current) close(); }}>
    <form className="expert-create-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={working}>
        <label>专家名称<input ref={nameRef} aria-label="专家名称" required maxLength={120} value={content.name} placeholder="例如：资料核对专家" onChange={event => setContent({ ...content, name: event.target.value })} /></label>
        <label>简介<textarea aria-label="简介" required maxLength={1000} rows={2} value={content.description} placeholder="说明这位专家的职责和适用场景" onChange={event => setContent({ ...content, description: event.target.value })} /></label>
        <label>专业指令<textarea aria-label="专业指令" required maxLength={16000} rows={8} value={content.instructions} placeholder="描述工作方法、判断标准、交付格式或边界要求" onChange={event => setContent({ ...content, instructions: event.target.value })} /></label>
        <ExpertModeFields content={content} edit={setContent} />
      </fieldset>
      <p className="resource-help">创建草稿后，可在专家配置中继续补充技能依赖、工具范围、连接器与使用范围，并检查发布。</p>
      {error && <p className="resource-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" disabled={working} onClick={close}>取消</button>
        <button type="submit" className="primary-action" disabled={working || !canSubmit}>{working ? '创建中…' : '创建草稿'}</button>
      </div>
    </form>
  </Panel>;
}

export function SeatExpertDefaultPanel({ close }: { close: () => void }) {
  const { api } = useApi();
  const [experts, setExperts] = useState<ManagedExpertSummary[]>();
  const [published, setPublished] = useState<CapabilityAdminSummary['experts']>([]);
  const [catalog, setCatalog] = useState<CapabilityManagementCatalog>();
  const [seat, setSeat] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    Promise.all([
      api<ManagedExpertSummary[]>(root),
      api<CapabilityManagementCatalog>('/api/admin/capabilities/catalog'),
      api<CapabilityAdminSummary>('/api/admin/capabilities/summary'),
    ]).then(([list, options, summary]) => {
      if (!current) return;
      setExperts(list); setCatalog(options); setPublished(summary.experts); setError('');
      setSeat(prior => options.seats.some(item => item.id === prior) ? prior : options.seats[0]?.id || '');
    }).catch(err => { if (current) setError(message(err)); });
    return () => { current = false; };
  }, [api, reload]);
  const seatChoices = useMemo(() => {
    const enabled = new Map(experts?.filter(item => !item.archived && item.state === 'enabled' &&
      (item.policy.mode === 'all' || item.policy.mode === 'seats' && item.policy.seatIds.length > 0))
      .map(item => [item.expertId, item.currentRevisionId]));
    return published
      .filter(item => enabled.get(item.expertId) === item.revisionId)
      .filter(item => {
        const policy = experts?.find(expert => expert.expertId === item.expertId)?.policy;
        return item.selectable && item.modes.includes('interactive') && item.expertId !== 'axon-general' &&
          (policy?.mode === 'all' || policy?.mode === 'seats' && policy.seatIds.includes(seat));
      })
      .map(({ expertId, name }) => ({ expertId, name, availability: { available: true, state: 'enabled' as const } }));
  }, [experts, published, seat]);
  return <Panel title="席位默认专家" className="seat-default-panel" close={close}>
    {error && <div className="resource-error" role="alert"><p>{error}</p><button type="button" onClick={() => setReload(n => n + 1)}>重新读取</button></div>}
    {!catalog && !error && <LoadingIndicator label="正在读取席位与专家目录…" />}
    {catalog && <section className="management-seat-default">
      {catalog.seats.length === 0 ? <p className="resource-help">当前未配置业务席位。</p> : <>
        <div className="management-section-header">
          <p className="resource-help">为业务席位指定新建会话时的默认专家。</p>
          <button type="button" onClick={() => setReload(n => n + 1)}><RefreshCw size={15} aria-hidden="true" />刷新</button>
        </div>
        <label>席位<select aria-label="席位" value={seat} onChange={event => setSeat(event.target.value)}>{catalog.seats.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {seat && <ExpertDefaultSettings key={seat} choices={seatChoices} path={`/api/admin/seats/${encodeURIComponent(seat)}/expert-default`} title="席位默认专家" help="仅作为新会话的默认选择；不向席位授予专家使用权，也不改变业务权限。" />}
      </>}
    </section>}
  </Panel>;
}

export function CapabilityManagement({ expertId, initialTab = 'edit', close, changed, openExpert, authoring }: {
  expertId: string; initialTab?: ExpertTab; close: () => void; changed: () => void;
  openExpert?: (expertId: string) => void; authoring?: (intent: DraftAuthoringIntent) => void;
}) {
  const { api, storageKey } = useApi();
  const [activeId, setActiveId] = useState(expertId);
  const [experts, setExperts] = useState<ManagedExpertSummary[]>();
  const [published, setPublished] = useState<CapabilityAdminSummary['experts']>([]);
  const [catalog, setCatalog] = useState<CapabilityManagementCatalog>();
  const [detail, setDetail] = useState<ManagedExpertDetail>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [reload, setReload] = useState(0);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    let current = true;
    Promise.all([
      api<ManagedExpertSummary[]>(root),
      api<CapabilityManagementCatalog>('/api/admin/capabilities/catalog'),
      api<CapabilityAdminSummary>('/api/admin/capabilities/summary'),
    ]).then(([list, options, summary]) => {
      if (!current) return;
      setExperts(list); setCatalog(options); setPublished(summary.experts); setError('');
    }).catch(err => { if (current) setError(message(err)); });
    return () => { current = false; };
  }, [api, reload]);
  useEffect(() => {
    if (!activeId) return;
    let current = true;
    api<ManagedExpertDetail>(`${root}/${encodeURIComponent(activeId)}`)
      .then(value => { if (current) { setDetail(value); setError(''); } })
      .catch(err => { if (current) setError(message(err)); });
    return () => { current = false; };
  }, [api, activeId, reload]);
  const candidates = useMemo(() => {
    const enabled = new Map(experts?.filter(item => !item.archived && item.state === 'enabled' &&
      (item.policy.mode === 'all' || item.policy.mode === 'seats' && item.policy.seatIds.length > 0))
      .map(item => [item.expertId, item.currentRevisionId]));
    return published.filter(item => enabled.get(item.expertId) === item.revisionId && item.modes.includes('delegated'));
  }, [experts, published]);
  const ready = detail?.expert.expertId === activeId ? detail : undefined;
  const discard = () => !dirty || window.confirm('有尚未保存的专家修改，是否放弃这些修改？');
  const leave = () => { if (!working && discard()) close(); };
  function refresh() { setReload(value => value + 1); changed(); }
  async function copy(sourceExpertId: string, revisionId: string) {
    if (working || !discard()) return;
    setWorking(true); setError('');
    const input = { copyFrom: { expertId: sourceExpertId, revisionId } };
    const action = sessionAction(storageKey('expert-management:create'), input);
    try {
      const value = await api<ManagedExpertDetail>(root, { ...input, clientActionId: action.id });
      action.complete();
      setDirty(false);
      setDetail(value);
      setActiveId(value.expert.expertId);
      openExpert?.(value.expert.expertId);
      refresh();
    } catch (err) { setError(message(err)); }
    finally { setWorking(false); }
  }
  const panelTitle = ready ? (ready.expert.name || '未命名专家') : '专家配置';
  return <Panel title={panelTitle} className="capability-management-panel" close={leave}>
    {error && <div className="resource-error" role="alert"><p>{error}</p><button type="button" disabled={working} onClick={() => setReload(value => value + 1)}>重新读取</button></div>}
    {(!catalog || !ready) && !error && <LoadingIndicator label="正在读取专家配置…" />}
    {catalog && ready && <div className="management-detail">
      <header className="management-expert-heading">
        <div className="management-expert-meta">
          <ExpertModeBadge modes={ready.expert.modes} />
          <span className={`expert-state-pill state-${stateTone(ready.expert)}`}>{stateLabel(ready.expert)}</span>
          {ready.expert.source === 'builtin' && <span className="management-meta-tag">系统内置</span>}
          {ready.expert.releaseVersion && <span className="management-meta-version">版本 {ready.expert.releaseVersion}</span>}
        </div>
        <div className="management-expert-actions">
          <button type="button" className="icon-button" aria-label="刷新专家配置" title="刷新专家配置" disabled={working} onClick={() => { if (discard()) { setDirty(false); refresh(); } }}><RefreshCw size={15} aria-hidden="true" /></button>
          {authoring && ready.expert.source !== 'builtin' && !ready.expert.archived && <button type="button" disabled={working} onClick={() => { if (!discard()) return; close(); authoring({ kind: 'expert', targetId: ready.expert.expertId, targetName: ready.expert.name, ...(ready.draft ? { baseline: { draftRevision: ready.draft.draftRevision, digest: ready.draft.draftDigest } } : {}) }); }}><MessageSquare size={15} aria-hidden="true" />对话修改当前草稿</button>}
          {ready.expert.currentRevisionId && <button type="button" disabled={working} onClick={() => void copy(ready.expert.expertId, ready.expert.currentRevisionId!)}><Copy size={15} aria-hidden="true" />复制为新专家</button>}
        </div>
      </header>
      {ready.expert.source === 'builtin' ? <section className="builtin-expert-view">
        <p className="management-info">系统内置配置由平台维护，可复制为独立组织专家。复制后需重新设置使用范围、检查并确认发布。</p>
        <h4>专业指令</h4><pre className="resource-text">{ready.current?.instructions || '使用平台通用工作能力。'}</pre>
        <h4>技能依赖</h4>{ready.current?.skills.length ? <ul>{ready.current.skills.map(skill => <li key={skill.id}>{skill.name}</li>)}</ul> : <p className="resource-help">无额外技能依赖。</p>}
        {ready.current?.allowedTools && <><h4>工具范围</h4><p>{ready.current.allowedTools.map(id => catalog.tools.find(tool => tool.id === id)?.name || id).join('、') || '无'}</p></>}
        {ready.expert.expertId.startsWith('role-') && ready.current?.modes.includes('delegated') &&
          <UsePolicy expertId={ready.expert.expertId} value={ready.expert.policy} catalog={catalog} changed={refresh} />}
      </section> : <ExpertEditor key={ready.expert.expertId} detail={ready} initialTab={initialTab} catalog={catalog} candidates={candidates} dirtyChanged={setDirty} changed={refresh} done={leave} />}
    </div>}
  </Panel>;
}

function ExpertEditor({ detail, initialTab, catalog, candidates, dirtyChanged, changed, done }: {
  detail: ManagedExpertDetail; initialTab: ExpertTab; catalog: CapabilityManagementCatalog; candidates: ExpertSummary[];
  dirtyChanged: (dirty: boolean) => void; changed: () => void; done: () => void;
}) {
  const { api, storageKey } = useApi();
  const draft = detail.draft;
  const [savedDraft, setSavedDraft] = useState<ExpertDraft>();
  const baseDraft = savedDraft && (!draft || savedDraft.draftRevision >= draft.draftRevision) ? savedDraft : draft;
  const [editedContent, setEditedContent] = useState<ExpertDraftContent>();
  const content = editedContent ?? baseDraft?.content ?? initialDraftContent();
  const [tab, setTab] = useState<ExpertTab>(initialTab);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [latest, setLatest] = useState<ExpertDraft>();
  const [notes, setNotes] = useState('');
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [acceptedRiskCodes, setAcceptedRiskCodes] = useState<string[]>([]);
  const [validation, setValidation] = useState<ExpertValidation>();
  const [historyId, setHistoryId] = useState('');
  const compareRef = useRef<HTMLDivElement>(null);

  const dirty = editedContent !== undefined && JSON.stringify(editedContent) !== JSON.stringify(baseDraft?.content);
  useEffect(() => { dirtyChanged(dirty); }, [dirty, dirtyChanged]);

  const interactive = (content.modes ?? ['interactive']).includes('interactive');
  const delegated = content.modes?.includes('delegated') ?? false;
  const url = `${root}/${encodeURIComponent(detail.expert.expertId)}`;
  const checks = validation?.draftDigest === baseDraft?.draftDigest ? validation : detail.validations.find(item => item.draftDigest === baseDraft?.draftDigest);
  const valid = Boolean(checks?.valid && checks.draftDigest === baseDraft?.draftDigest);
  const trial = detail.trials.find(item => item.draftDigest === baseDraft?.draftDigest && item.validationId === checks?.validationId && item.status === 'succeeded' && item.confirmedAt && item.evidence?.success && item.decision?.approved !== false);
  const policyClosed = detail.expert.policy.mode === 'none' || detail.expert.policy.mode === 'seats' && !detail.expert.policy.seatIds.length;
  const unackedWarnings = Boolean(checks?.issues.some(issue => issue.severity === 'warning' && !acceptedRiskCodes.includes(issue.code)));
  const showTrialTab = interactive || detail.trials.length > 0;
  const activeTab: ExpertTab = !showTrialTab && tab === 'trial' ? 'publish' : tab;

  const selectedSkillCount = content.skillIds.length + (content.skillRefs?.length || 0);
  const selectedToolCount = content.allowedTools.length;
  const selectedConnectorCount = (content.connectorRequirements || []).reduce((sum, item) => sum + item.actions.length, 0);
  const enabledConnectors = (catalog.connectors || []).filter(connection => connection.kind === 'mcp' && connection.state === 'enabled');

  function edit(value: ExpertDraftContent) {
    setEditedContent(value);
    setNotice('');
  }
  async function run(action: () => Promise<void>) {
    if (working) return;
    setWorking(true); setError(''); setNotice('');
    try { await action(); }
    catch (err) { setError(message(err)); }
    finally { setWorking(false); }
  }
  async function save(advance = false) {
    if (!baseDraft) return;
    await run(async () => {
      const saved = await api<ExpertDraft>(`${url}/draft`, { expectedDraftRevision: baseDraft.draftRevision, content }, 'PUT');
      setSavedDraft(saved);
      setEditedContent(undefined);
      setLatest(undefined);
      dirtyChanged(false);
      setNotice('草稿已保存，已发布会话不受影响。');
      changed();
      if (advance) setTab('policy');
    });
  }
  async function readLatest() {
    await run(async () => {
      const value = await api<ManagedExpertDetail>(url);
      if (value.draft) setLatest(value.draft);
    });
  }
  async function validate(targetDraft = baseDraft) {
    if (!targetDraft) return;
    await run(async () => {
      const value = await api<ExpertValidation>(`${url}/validate`, { expectedDraftRevision: targetDraft.draftRevision });
      setValidation(value);
      setNotice(value.valid ? '配置检查通过，可确认发布。' : '配置检查未通过，请处理下列问题。');
      changed();
    });
  }
  async function publish() {
    if (!baseDraft || !checks || !publishConfirmed || dirty) return;
    const input = {
      expectedDraftRevision: baseDraft.draftRevision,
      expectedCurrentRevisionId: detail.expert.currentRevisionId,
      validationId: checks.validationId,
      ...(trial ? { trialId: trial.trialId } : {}),
      releaseNotes: notes,
      acceptedRiskCodes,
    };
    const action = sessionAction(storageKey(`expert-publish:${detail.expert.expertId}`), input);
    await run(async () => {
      const value = await api<ExpertPublication>(`${url}/publish`, { ...input, clientActionId: action.id });
      action.complete();
      setNotes('');
      setPublishConfirmed(false);
      setNotice(`版本 ${value.releaseVersion} 已发布；已有会话继续原配置。`);
      changed();
      setTab('history');
    });
  }
  async function restoreHistory() {
    if (!baseDraft || !historyId || dirty) return;
    await run(async () => {
      const previous = await api<{ content: ExpertDraftContent }>(`${url}/revisions/${encodeURIComponent(historyId)}`);
      const saved = await api<ExpertDraft>(`${url}/draft`, { expectedDraftRevision: baseDraft.draftRevision, content: previous.content }, 'PUT');
      setSavedDraft(saved);
      setEditedContent(undefined);
      dirtyChanged(false);
      setNotice('历史内容已保存为当前工作草稿，请重新检查并确认发布；试用可选。');
      changed();
    });
  }

  const tabs: Array<[ExpertTab, string]> = [
    ['edit', '基本与能力配置'],
    ['policy', '使用范围'],
    ['publish', '检查与发布'],
    ...(showTrialTab ? [['trial', '隔离试用'] as [ExpertTab, string]] : []),
    ['history', '发布历史'],
    ['lifecycle', '状态管理'],
  ];

  const canPublish = !working && !dirty && valid && !unackedWarnings && publishConfirmed && Boolean(notes.trim()) && !detail.expert.archived && !policyClosed;

  return <>
    <nav className="management-tabs" aria-label="专家配置分类">
      {tabs.map(([id, label]) => <button key={id} type="button" aria-current={activeTab === id ? 'page' : undefined} onClick={() => { setTab(id); setError(''); }}>{label}</button>)}
    </nav>
    {error && <div className="resource-error" role="alert"><p>{error}</p>{activeTab === 'edit' && <button type="button" disabled={working} onClick={() => void readLatest()}>查看最新草稿</button>}</div>}
    {notice && <p className="management-info" role="status">{notice}</p>}

    {activeTab === 'edit' && <form className="expert-editor" onSubmit={event => { event.preventDefault(); void save(false); }}>
      <fieldset disabled={working || detail.expert.archived}>
        <section className="expert-form-section">
          <h4>基本设定</h4>
          <label>专家名称<input aria-label="专家名称" required maxLength={120} value={content.name} onChange={event => edit({ ...content, name: event.target.value })} /></label>
          <label>简介<textarea aria-label="简介" required maxLength={1000} rows={2} value={content.description} onChange={event => edit({ ...content, description: event.target.value })} /></label>
          <label>专业指令<textarea aria-label="专业指令" required maxLength={16000} rows={10} value={content.instructions} onChange={event => edit({ ...content, instructions: event.target.value })} /></label>
        </section>

        <section className="expert-form-section">
          <h4>运行与能力范围</h4>
          <ExpertModeFields content={content} edit={edit} />
          <fieldset>
            <legend>技能依赖<span className="legend-count" aria-hidden="true">已选 {selectedSkillCount}</span></legend>
            <p className="resource-help">选择内置技能或已发布技能修订。发布新技能不会自动更新此处已固定的依赖。</p>
            {catalog.skills.map(skill => <label className="management-check" key={`${skill.id}:${skill.revisionId || 'builtin'}`}>
              <input type="checkbox" checked={skill.packageDigest ? content.skillRefs?.some(ref => ref.skillId === skill.id && ref.revisionId === skill.revisionId) || false : content.skillIds.includes(skill.id)} onChange={event => skill.packageDigest && skill.revisionId ? edit({ ...content, skillRefs: event.target.checked ? [...(content.skillRefs || []).filter(ref => ref.skillId !== skill.id), { skillId: skill.id, revisionId: skill.revisionId!, packageDigest: skill.packageDigest! }] : (content.skillRefs || []).filter(ref => ref.skillId !== skill.id) }) : edit({ ...content, skillIds: event.target.checked ? [...content.skillIds, skill.id] : content.skillIds.filter(id => id !== skill.id) })} />
              <span><strong>{skill.name}</strong><small>{skill.description}{skill.packageDigest ? ' · 固定所选发布修订；技能试用非前置条件' : ''}</small></span>
            </label>)}
            {content.skillRefs?.filter(ref => !catalog.skills.some(skill => skill.id === ref.skillId && skill.revisionId === ref.revisionId)).map(ref => <p key={ref.skillId}>已固定的历史技能修订：{ref.skillId}<button type="button" onClick={() => edit({ ...content, skillRefs: content.skillRefs?.filter(item => item.skillId !== ref.skillId) })}>移除依赖</button></p>)}
          </fieldset>
          <fieldset>
            <legend>工具范围<span className="legend-count" aria-hidden="true">已选 {selectedToolCount}</span></legend>
            <p className="resource-help">此处勾选原有工具；连接器动作在下方单独选择。</p>
            {([['read', '读取'], ['files', '文件作业'], ['business', '业务动作']] as const).map(([group, title]) => <div className="management-tool-group" key={group}>
              <h4>{title}</h4>
              {catalog.tools.filter(tool => tool.group === group).map(tool => <label className="management-check" key={tool.id}>
                <input type="checkbox" checked={content.allowedTools.includes(tool.id)} disabled={delegated && !interactive && tool.subagentTier === 4 && !content.allowedTools.includes(tool.id)} onChange={event => edit({ ...content, allowedTools: event.target.checked ? [...content.allowedTools, tool.id] : content.allowedTools.filter(id => id !== tool.id) })} />
                <span>{tool.name}{delegated && <ToolTier tier={tool.subagentTier} dual={interactive} id={tool.id} />}{tool.requiresFileEnvironment && <small>运行时需要文件执行环境</small>}</span>
              </label>)}
            </div>)}
          </fieldset>
          <ExpertTeamFields content={content} edit={edit} candidates={candidates} expertId={detail.expert.expertId} />
          <fieldset>
            <legend>连接器依赖<span className="legend-count" aria-hidden="true">已选 {selectedConnectorCount}</span></legend>
            <p className="resource-help">选择已开放的具体连接与动作。连接器权限和本人凭证在每次调用时核对。</p>
            {enabledConnectors.length === 0 && !content.connectorRequirements?.length && <p className="resource-help">当前暂无已启用的远程 MCP 连接器。</p>}
            {enabledConnectors.map(connection => <div className="management-tool-group" key={connection.connectorId}>
              <h4>{connection.name}</h4>
              {connection.tools.filter(tool => tool.available).map(tool => {
                const checked = content.connectorRequirements?.some(ref => ref.connectorId === connection.connectorId && ref.actions.some(action => action.name === tool.name && action.contractDigest === tool.contractDigest)) || false;
                return <label className="management-check" key={`${tool.name}:${tool.contractDigest}`}>
                  <input type="checkbox" checked={checked} disabled={delegated && !interactive && !checked} onChange={event => {
                    const previous = content.connectorRequirements || [];
                    const actions = previous.find(ref => ref.connectorId === connection.connectorId)?.actions.filter(action => action.name !== tool.name) || [];
                    if (event.target.checked) actions.push({ name: tool.name, contractDigest: tool.contractDigest });
                    edit({ ...content, connectorRequirements: [...previous.filter(ref => ref.connectorId !== connection.connectorId), ...(actions.length ? [{ connectorId: connection.connectorId, actions }] : [])] });
                  }} />
                  <span><strong>{tool.name}</strong>{delegated && <ToolTier tier={4} dual={interactive} />}{tool.description && <small>{tool.description}</small>}</span>
                </label>;
              })}
            </div>)}
            {content.connectorRequirements?.flatMap(ref => ref.actions.filter(action => !(catalog.connectors || []).some(connection => connection.connectorId === ref.connectorId && connection.state === 'enabled' && connection.tools.some(tool => tool.available && tool.name === action.name && tool.contractDigest === action.contractDigest))).map(action => <p key={`${ref.connectorId}:${action.name}`}>已固定但当前不可选的连接动作：{(catalog.connectors || []).find(connection => connection.connectorId === ref.connectorId)?.name || ref.connectorId} · {action.name}<button type="button" onClick={() => edit({ ...content, connectorRequirements: content.connectorRequirements?.flatMap(item => item.connectorId !== ref.connectorId ? [item] : item.actions.filter(value => value.name !== action.name).length ? [{ ...item, actions: item.actions.filter(value => value.name !== action.name) }] : []) })}>移除连接动作</button></p>))}
          </fieldset>
        </section>
      </fieldset>

      {latest && <section className="management-compare">
        <h4>最新草稿（只读）</h4>
        <dl><dt>名称</dt><dd>{latest.content.name}</dd><dt>简介</dt><dd>{latest.content.description}</dd></dl>
        <pre>{latest.content.instructions}</pre>
        <DelegationSummary content={latest.content} candidates={candidates} />
        <p>本地修改已保留。使用最新草稿会放弃当前输入。</p>
        <button type="button" onClick={() => { setSavedDraft(latest); setEditedContent(undefined); setLatest(undefined); setError(''); dirtyChanged(false); changed(); }}>放弃修改，使用最新草稿</button>
      </section>}

      <div className="management-sticky-footer">
        <span className="management-dirty-status">{dirty ? '有未保存修改' : '草稿已保存'}</span>
        <div className="management-footer-actions">
          <button type="submit" disabled={working || !dirty || !baseDraft || detail.expert.archived}>{working ? '保存中…' : '保存草稿'}</button>
          <button type="button" className="primary-action" disabled={working || !baseDraft || detail.expert.archived} onClick={() => { if (dirty) void save(true); else setTab('policy'); }}>{dirty ? '保存并继续' : '下一步：使用范围'}</button>
        </div>
      </div>
    </form>}

    {activeTab === 'policy' && <UsePolicy
      expertId={detail.expert.expertId}
      value={detail.expert.policy}
      catalog={catalog}
      disabled={detail.expert.archived}
      changed={changed}
      onBack={() => setTab('edit')}
      onContinue={() => { setTab('publish'); if (!dirty && baseDraft) void validate(baseDraft); }}
    />}

    {activeTab === 'publish' && <section className="expert-checks">
      {!detail.expert.archived && <div className={`publish-readiness${canPublish ? ' is-ready' : ''}`}>
        {dirty ? <><span>请先保存草稿修改后再检查和发布。</span><button type="button" onClick={() => setTab('edit')}>返回基本配置</button></>
          : policyClosed ? <><span>尚未开放业务席位使用范围，发布前请先配置。</span><button type="button" onClick={() => setTab('policy')}>设置使用范围</button></>
            : !valid ? <span>发布前请完成配置检查并确保通过。</span>
              : unackedWarnings ? <span>请先逐项勾选确认下方配置风险提示。</span>
                : !notes.trim() ? <span>请填写发布说明并勾选发布确认。</span>
                  : !publishConfirmed ? <span>请勾选“我已核对配置和使用范围，确认发布。”。</span>
                    : <span>已满足全部发布条件，可发布新版本。</span>}
      </div>}

      <section className="expert-check-block">
        <div className="management-actions">
          <button type="button" disabled={working} onClick={() => setTab('policy')}>上一步：使用范围</button>
          <button type="button" className={valid ? undefined : 'primary-action'} disabled={working || dirty || !baseDraft || detail.expert.archived} onClick={() => void validate()}>检查配置</button>
        </div>
        <p className="resource-help">{interactive ? '保存配置后检查。检查仅核对静态配置与依赖，不调用模型。' : '保存后可检查并发布；纯子专家通过专家团委派运行。'}</p>
        {checks && <>
          <h4>{checks.valid ? '检查通过' : '检查未通过'}</h4>
          <ul className="management-issues">{checks.issues.map((issue, index) => <li key={`${issue.code}:${index}`} className={issue.severity === 'error' ? 'resource-error' : ''}>{issue.message}</li>)}</ul>
          {checks.issues.length === 0 && <p>未发现配置问题。</p>}
          {checks.issues.filter(issue => issue.severity === 'warning').map(issue => <label className="management-check" key={issue.code}>
            <input type="checkbox" checked={acceptedRiskCodes.includes(issue.code)} onChange={event => setAcceptedRiskCodes(event.target.checked ? [...acceptedRiskCodes, issue.code] : acceptedRiskCodes.filter(code => code !== issue.code))} />
            <span>我已了解：{issue.message}</span>
          </label>)}
        </>}
      </section>

      <section className="expert-publish">
        <h4>发布专家</h4>
        <p>新会话将使用新版本，已有会话保持原配置。</p>
        <div className="expert-trial-callout">
          <p className="resource-help">{trial ? '当前草稿已有管理员确认的隔离试用记录，发布时将自动关联。' : '试用用于验证效果，不影响发布。'}</p>
          {showTrialTab && <button type="button" disabled={working} onClick={() => setTab('trial')}>{trial ? '查看隔离试用' : '前往隔离试用（可选）'}</button>}
        </div>
        <label>发布说明<textarea aria-label="发布说明" value={notes} rows={3} maxLength={2000} disabled={working || detail.expert.archived} onChange={event => setNotes(event.target.value)} /></label>
        <label className="management-check"><input type="checkbox" checked={publishConfirmed} onChange={event => setPublishConfirmed(event.target.checked)} disabled={working || detail.expert.archived} /><span>我已核对配置和使用范围，确认发布。</span></label>
        <div className="management-actions">
          <button type="button" className="primary-action" disabled={!canPublish} onClick={() => void publish()}>{working ? '发布中…' : '发布新版本'}</button>
        </div>
      </section>
    </section>}

    {activeTab === 'trial' && baseDraft && <section className="expert-trial-tab">
      {(dirty || !valid) && interactive && <div className="publish-readiness">
        <span>{dirty ? '当前草稿有未保存修改，保存并完成配置检查后可发起隔离试用。' : '发起隔离试用前，请先在“检查与发布”页完成配置检查。'}</span>
        <button type="button" onClick={() => setTab(dirty ? 'edit' : 'publish')}>{dirty ? '返回基本配置' : '前往检查配置'}</button>
      </div>}
      <ExpertTrial interactive={interactive} expertId={detail.expert.expertId} draft={baseDraft} validation={checks} disabled={!valid || dirty || detail.expert.archived} trials={detail.trials} changed={changed} />
    </section>}

    {activeTab === 'history' && <section className="expert-history">
      <div className="management-section-header">
        <h4>发布历史</h4>
        <button type="button" disabled={working} onClick={done}>完成</button>
      </div>
      {!detail.publications.length && <p className="resource-help">尚未发布任何版本。</p>}
      <div className="expert-history-list">
        {detail.publications.map(publication => <article key={publication.publicationId} className={historyId === publication.revisionId ? 'is-selected' : undefined}>
          <div className="expert-history-item-head">
            <div>
              <strong>版本 {publication.releaseVersion}</strong>
              <small>{new Date(publication.publishedAt).toLocaleString()}</small>
            </div>
            <button type="button" aria-pressed={historyId === publication.revisionId} disabled={working} onClick={() => {
              setHistoryId(prev => prev === publication.revisionId ? '' : publication.revisionId);
              requestAnimationFrame(() => compareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
            }}>{historyId === publication.revisionId ? '收起差异' : '查看差异'}</button>
          </div>
          <p>{publication.releaseNotes}</p>
        </article>)}
      </div>
      {historyId && <div ref={compareRef} className="expert-history-compare">
        <div className="management-section-header">
          <h4>版本差异（版本 {detail.publications.find(item => item.revisionId === historyId)?.releaseVersion} 对比当前草稿）</h4>
          <button type="button" disabled={working} onClick={() => setHistoryId('')}>关闭对比</button>
        </div>
        <RevisionComparison key={historyId} candidates={candidates} catalog={catalog} expertId={detail.expert.expertId} revisionId={historyId} current={baseDraft?.content} />
        {!detail.expert.archived && <div className="management-actions">
          <button type="button" disabled={working || dirty} onClick={() => void restoreHistory()}>确认将所选历史内容保存为工作草稿</button>
          {dirty && <span className="resource-help">请先保存或放弃当前未保存修改后再恢复历史版本。</span>}
        </div>}
      </div>}
      <h4>操作记录</h4>
      <ul className="management-audit">
        {detail.audit.map(item => <li key={item.auditId}>
          <strong>{auditLabels[item.action] || item.action}</strong>
          <span>{new Date(item.createdAt).toLocaleString()}</span>
          {typeof item.details === 'object' && item.details !== null && 'reason' in item.details && typeof item.details.reason === 'string' && <span className="audit-reason">原因：{item.details.reason}</span>}
        </li>)}
      </ul>
    </section>}

    {activeTab === 'lifecycle' && <ExpertLifecycleSection detail={detail} changed={changed} />}
  </>;
}

function ExpertLifecycleSection({ detail, changed }: { detail: ManagedExpertDetail; changed: () => void }) {
  const { api, storageKey } = useApi();
  const [pendingAction, setPendingAction] = useState<'disable' | 'enable' | 'archive'>();
  const [revisionTarget, setRevisionTarget] = useState('');
  const [reason, setReason] = useState('');
  const [impact, setImpact] = useState<ExpertImpact>();
  const [impactLoading, setImpactLoading] = useState(false);
  const [impactError, setImpactError] = useState('');
  const [banImpact, setBanImpact] = useState<ExpertImpact>();
  const [banLoading, setBanLoading] = useState(false);
  const [banError, setBanError] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const url = `${root}/${encodeURIComponent(detail.expert.expertId)}`;
  const published = Boolean(detail.expert.currentRevisionId);

  async function loadImpact() {
    setImpactLoading(true); setImpactError('');
    try { setImpact(await api<ExpertImpact>(`${url}/impact`)); }
    catch (err) { setImpactError(message(err)); }
    finally { setImpactLoading(false); }
  }
  async function loadBanImpact() {
    setBanLoading(true); setBanError('');
    try { setBanImpact(await api<ExpertImpact>(`${url}/impact`)); }
    catch (err) { setBanError(message(err)); }
    finally { setBanLoading(false); }
  }
  function openAction(action: 'disable' | 'enable' | 'archive') {
    if (pendingAction === action) {
      setPendingAction(undefined); setReason(''); setRevisionTarget(''); setError('');
      return;
    }
    setPendingAction(action);
    setRevisionTarget('');
    setReason('');
    setError('');
    setNotice('');
    setImpact(undefined);
    void loadImpact();
  }
  async function applyLifecycle() {
    if (!pendingAction || !impact || !reason.trim() || working) return;
    setWorking(true); setError(''); setNotice('');
    const input = {
      expectedCurrentRevisionId: detail.expert.currentRevisionId,
      expectedStateRevision: detail.expert.stateRevision,
      action: pendingAction,
      ...(pendingAction !== 'archive' && revisionTarget ? { revisionId: revisionTarget } : {}),
      reason,
    };
    const action = sessionAction(storageKey(`expert-lifecycle:${detail.expert.expertId}`), input);
    try {
      await api<ManagedExpertDetail>(`${url}/lifecycle`, { ...input, clientActionId: action.id });
      action.complete();
      setPendingAction(undefined);
      setImpact(undefined);
      setReason('');
      setRevisionTarget('');
      setNotice('状态已更新；不会自动重放工作。');
      changed();
    } catch (err) { setError(message(err)); }
    finally { setWorking(false); }
  }

  const actionTitle = pendingAction === 'disable' ? '确认普通停用' : pendingAction === 'enable' ? '确认恢复启用' : published ? '确认归档专家' : '确认归档草稿';
  const confirmButtonLabel = pendingAction === 'disable' ? '确认停用' : pendingAction === 'enable' ? '确认恢复' : '确认归档';

  return <section className="expert-lifecycle-panel">
    <h4>状态管理</h4>
    <p className="resource-help">当前状态：<strong>{stateLabel(detail.expert)}</strong>{detail.expert.releaseVersion ? ` · 当前版本 ${detail.expert.releaseVersion}` : ''}。普通停用阻止新工作，已接受的请求可按原配置收尾；恢复只解除普通停用。</p>
    {notice && <p className="management-info" role="status">{notice}</p>}

    {detail.expert.archived ? <p className="management-info">此专家已归档，不可再编辑或启用，历史发布与审计记录仍保留。</p> : <>
      <div className="lifecycle-action-bar">
        {published && detail.expert.state !== 'disabled' && <button type="button" aria-expanded={pendingAction === 'disable'} disabled={working} onClick={() => openAction('disable')}>普通停用</button>}
        {published && (detail.expert.state === 'disabled' || detail.publications.length > 1) && <button type="button" aria-expanded={pendingAction === 'enable'} disabled={working} onClick={() => openAction('enable')}>{detail.expert.state === 'disabled' ? '恢复启用' : '恢复已停用版本'}</button>}
        <button type="button" className="danger-action" aria-expanded={pendingAction === 'archive'} disabled={working} onClick={() => openAction('archive')}>{published ? '归档专家' : '归档草稿'}</button>
      </div>

      {pendingAction && <section className="lifecycle-confirm-card" aria-label={actionTitle}>
        <div className="management-section-header">
          <h5>{actionTitle}</h5>
          <button type="button" disabled={working} onClick={() => { setPendingAction(undefined); setReason(''); setError(''); }}>取消</button>
        </div>
        {impactLoading && <LoadingIndicator label="正在评估变更影响…" />}
        {impactError && <div className="resource-error" role="alert"><p>{impactError}</p><button type="button" onClick={() => void loadImpact()}>重新评估影响</button></div>}
        {impact && <div className="management-impact">
          <strong>{detail.expert.name} · {pendingAction !== 'archive' && revisionTarget ? `版本 ${detail.publications.find(item => item.revisionId === revisionTarget)?.releaseVersion}` : '整个专家'}</strong>
          <p>活跃请求：{impact.activeRequests} · 默认引用：{impact.defaultReferences} · 依赖专家：{impact.dependentExperts ?? '未知'}</p>
          <p>依赖专家数统计在最新发布版本中绑定此专家的主专家。{pendingAction === 'enable' ? '恢复后，获准席位可再次委派相应版本。' : '停用或归档后，涉及受限版本的专家团将无法委派该成员，已接受的请求可收尾。'}</p>
        </div>}
        {pendingAction !== 'archive' && detail.publications.length > 0 && <label>影响范围
          <select aria-label="影响范围" value={revisionTarget} disabled={working} onChange={event => setRevisionTarget(event.target.value)}>
            <option value="">整个专家</option>
            {detail.publications.map(item => <option value={item.revisionId} key={item.publicationId}>版本 {item.releaseVersion}</option>)}
          </select>
        </label>}
        <label>操作原因<textarea aria-label="操作原因" value={reason} disabled={working} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} placeholder="说明停用、恢复或归档原因，将记入操作审计" /></label>
        {error && <p className="resource-error" role="alert">{error}</p>}
        <div className="management-actions">
          <button type="button" className={pendingAction === 'archive' ? 'danger-action' : 'primary-action'} disabled={working || !impact || !reason.trim()} onClick={() => void applyLifecycle()}>{working ? '处理中…' : confirmButtonLabel}</button>
          <button type="button" disabled={working} onClick={() => { setPendingAction(undefined); setReason(''); setError(''); }}>取消</button>
        </div>
      </section>}
    </>}

    {published && <details className="lifecycle-ban-impact" onToggle={event => { if (event.currentTarget.open && !banImpact && !banLoading) void loadBanImpact(); }}>
      <summary>紧急封禁影响评估（只读）</summary>
      <div className="lifecycle-ban-body">
        {banLoading && <LoadingIndicator label="正在读取紧急封禁影响…" />}
        {banError && <p className="resource-error" role="alert">{banError}</p>}
        {banImpact && <div className="management-impact">
          <strong>{detail.expert.name} · 整个专家</strong>
          <p>活跃请求：{banImpact.activeRequests} · 默认引用：{banImpact.defaultReferences} · 依赖专家：{banImpact.dependentExperts ?? '未知'}</p>
          <p>紧急封禁将中止使用相应版本的活跃请求，阻止后续委派。封禁操作仅由运维命令执行，界面不提供封禁执行操作。</p>
        </div>}
        <button type="button" disabled={banLoading} onClick={() => void loadBanImpact()}>刷新影响评估</button>
      </div>
    </details>}
  </section>;
}

function UsePolicy({ expertId, value, catalog, disabled = false, changed, onBack, onContinue }: {
  expertId: string; value: ExpertUsePolicy; catalog: CapabilityManagementCatalog; disabled?: boolean;
  changed: () => void; onBack?: () => void; onContinue?: () => void;
}) {
  const { api, storageKey } = useApi();
  const [savedPolicy, setSavedPolicy] = useState<ExpertUsePolicy>();
  const base = savedPolicy && savedPolicy.revision >= value.revision ? savedPolicy : value;
  const [edited, setEdited] = useState<{ mode: ExpertUsePolicy['mode']; seatIds: string[] }>();
  const mode = edited?.mode ?? base.mode;
  const seats = edited?.seatIds ?? base.seatIds;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const policyDirty = edited !== undefined && (mode !== base.mode || JSON.stringify([...seats].sort()) !== JSON.stringify([...base.seatIds].sort()));
  const invalidSeats = mode === 'seats' && seats.length === 0;
  async function save(advance = false) {
    if (working || invalidSeats) return;
    const input = { expectedRevision: base.revision, mode, seatIds: mode === 'seats' ? seats : [] };
    const action = sessionAction(storageKey(`expert-policy:${expertId}`), input);
    setWorking(true); setError(''); setNotice('');
    try {
      const saved = await api<ExpertUsePolicy>(`${root}/${encodeURIComponent(expertId)}/policy`, { ...input, clientActionId: action.id }, 'PUT');
      action.complete();
      setSavedPolicy(saved);
      setEdited(undefined);
      setNotice('使用范围已保存。');
      changed();
      if (advance) onContinue?.();
    } catch (err) { setError(message(err)); }
    finally { setWorking(false); }
  }
  return <section className="expert-policy">
    <h4>席位使用范围</h4>
    <p>新专家默认未开放。此设置只控制专家使用，不增加任何业务权限；账号拒绝仍然优先。</p>
    <label>开放方式
      <select aria-label="开放方式" value={mode} disabled={working || disabled} onChange={event => { setEdited({ mode: event.target.value as typeof mode, seatIds: seats }); setNotice(''); }}>
        <option value="none">暂不开放</option>
        <option value="all">全部获准业务席位</option>
        <option value="seats">指定席位</option>
      </select>
    </label>
    {mode === 'seats' && <fieldset disabled={working || disabled}>
      <legend>选择获准席位</legend>
      {catalog.seats.map(seat => <label className="management-check" key={seat.id}>
        <input type="checkbox" checked={seats.includes(seat.id)} onChange={event => { setEdited({ mode, seatIds: event.target.checked ? [...seats, seat.id] : seats.filter(id => id !== seat.id) }); setNotice(''); }} />
        <span>{seat.name}</span>
      </label>)}
    </fieldset>}
    {error && <p className="resource-error" role="alert">{error} 请刷新核对最新范围，本地选择仍保留。</p>}
    {notice && <p className="management-info" role="status">{notice}</p>}
    <div className="management-actions">
      {onBack && <button type="button" disabled={working} onClick={onBack}>上一步：基本配置</button>}
      <button type="button" className={onContinue ? undefined : 'primary-action'} disabled={working || disabled || !policyDirty || invalidSeats} onClick={() => void save(false)}>{working ? '保存中…' : '保存使用范围'}</button>
      {onContinue && <button type="button" className="primary-action" disabled={working || disabled || (policyDirty && invalidSeats)} onClick={() => { if (policyDirty) void save(true); else onContinue(); }}>{policyDirty ? '保存范围并继续' : '下一步：检查与发布'}</button>}
    </div>
  </section>;
}

function RevisionComparison({ expertId, revisionId, current, catalog, candidates }: { candidates: ExpertSummary[]; expertId: string; revisionId: string; current?: ExpertDraftContent; catalog: CapabilityManagementCatalog }) {
  const { api } = useApi();
  const [value, setValue] = useState<ExpertDraftContent>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<{ content: ExpertDraftContent }>(`${root}/${encodeURIComponent(expertId)}/revisions/${encodeURIComponent(revisionId)}`).then(result => { if (active) setValue(result.content); }).catch(err => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [api, expertId, revisionId]);
  return <div className="management-compare">{error ? <p role="alert" className="resource-error">{error}</p> : !value ? <LoadingIndicator label="正在读取历史配置…" /> : <>{(['name', 'description', 'instructions'] as const).map(field => <section key={field}><h5>{({ name: '名称', description: '简介', instructions: '专业指令' })[field]}{current && value[field] !== current[field] ? ' · 已变化' : ''}</h5><div className="management-diff"><div><strong>历史版本</strong><pre>{value[field]}</pre></div><div><strong>当前草稿</strong><pre>{current?.[field] || '（无草稿）'}</pre></div></div></section>)}{(['skillIds', 'allowedTools'] as const).map(field => <section key={field}><h5>{field === 'skillIds' ? '技能依赖' : '工具范围'}{current && JSON.stringify(value[field]) !== JSON.stringify(current[field]) ? ' · 已变化' : ''}</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong><p>{content?.[field].map(id => (field === 'skillIds' ? catalog.skills : catalog.tools).find(item => item.id === id)?.name || id).join('、') || '无'}</p></div>)}</div></section>)}<section><h5>运行模式与专家团</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong>{content && <DelegationSummary content={content} candidates={candidates} />}</div>)}</div></section><section><h5>连接器依赖{current && JSON.stringify(value.connectorRequirements || []) !== JSON.stringify(current.connectorRequirements || []) ? ' · 已变化' : ''}</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong>{content?.connectorRequirements?.length ? content.connectorRequirements.map(ref => <p key={ref.connectorId}>{catalog.connectors?.find(connection => connection.connectorId === ref.connectorId)?.name || ref.connectorId} · {ref.actions.map(action => action.name).join('、')}</p>) : <p>无</p>}</div>)}</div></section></>}</div>;
}
