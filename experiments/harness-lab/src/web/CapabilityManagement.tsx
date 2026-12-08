import type { DraftAuthoringIntent } from './useComposerSelections';
import { useEffect, useMemo, useState } from 'react';
import { Copy, Plus, RefreshCw } from 'lucide-react';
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

const root = '/api/admin/capabilities/experts';
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请核对状态后再试。';
const stateLabel = (expert: ManagedExpertSummary) => expert.archived ? '已归档' : expert.state === 'disabled' ? '已停用' : expert.state === 'banned' ? '受限制' : expert.currentRevisionId ? '已发布' : '草稿';

export function CapabilityManagement({ close, changed, embedded = false, initialExpertId = '', authoring }: { authoring?: (intent: DraftAuthoringIntent) => void; close: () => void; changed: () => void; embedded?: boolean; initialExpertId?: string }) {
  const { api, storageKey } = useApi();
  const [experts, setExperts] = useState<ManagedExpertSummary[]>();
  const [published, setPublished] = useState<CapabilityAdminSummary['experts']>([]);
  const [catalog, setCatalog] = useState<CapabilityManagementCatalog>();
  const [detail, setDetail] = useState<ManagedExpertDetail>();
  const [selected, setSelected] = useState(initialExpertId);
  const [section, setSection] = useState<'experts' | 'seats'>('experts');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [reload, setReload] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [seat, setSeat] = useState('');
  useEffect(() => {
    let current = true;
    Promise.all([api<ManagedExpertSummary[]>(root), api<CapabilityManagementCatalog>('/api/admin/capabilities/catalog'), api<CapabilityAdminSummary>('/api/admin/capabilities/summary')]).then(([list, options, summary]) => {
      if (!current) return;
      setExperts(list); setCatalog(options); setPublished(summary.experts); setError('');
      setSelected(prior => list.some(expert => expert.expertId === prior) ? prior : list[0]?.expertId || '');
      setSeat(prior => options.seats.some(item => item.id === prior) ? prior : options.seats[0]?.id || '');
    }).catch(error => { if (current) setError(message(error)); });
    return () => { current = false; };
  }, [api, reload]);
  useEffect(() => {
    if (!selected) return;
    let current = true;
    api<ManagedExpertDetail>(`${root}/${encodeURIComponent(selected)}`).then(value => { if (current) { setDetail(value); setError(''); } }).catch(error => { if (current) setError(message(error)); });
    return () => { current = false; };
  }, [api, selected, reload]);
  // Managed list fields can reflect an unpublished draft. Bind only an enabled, published revision.
  const available = useMemo(() => {
    const enabled = new Map(experts?.filter(item => !item.archived && item.state === 'enabled' &&
      (item.policy.mode === 'all' || item.policy.mode === 'seats' && item.policy.seatIds.length > 0))
      .map(item => [item.expertId, item.currentRevisionId]));
    return published.filter(item => enabled.get(item.expertId) === item.revisionId);
  }, [experts, published]);
  const candidates = available.filter(item => item.modes.includes('delegated'));
  const seatChoices = available.filter(item => {
    const policy = experts?.find(expert => expert.expertId === item.expertId)?.policy;
    return item.selectable && item.modes.includes('interactive') && item.expertId !== 'axon-general' &&
      (policy?.mode === 'all' || policy?.mode === 'seats' && policy.seatIds.includes(seat));
  }).map(({ expertId, name }) => ({ expertId, name, availability: { available: true, state: 'enabled' as const } }));
  const ready = detail?.expert.expertId === selected ? detail : undefined;
  const discard = () => !dirty || window.confirm('有尚未保存的专家修改，是否放弃这些修改？');
  function refresh() { setReload(value => value + 1); changed(); }
  async function create(copyFrom?: { expertId: string; revisionId?: string }) {
    if (working || !discard()) return;
    setWorking(true); setError('');
    const input = { ...(copyFrom ? { copyFrom } : {}) };
    const action = sessionAction(storageKey('expert-management:create'), input);
    try {
      const value = await api<ManagedExpertDetail>(root, { ...input, clientActionId: action.id });
      action.complete(); setDirty(false); setDetail(value); setSelected(value.expert.expertId); refresh();
    } catch (error) { setError(message(error)); }
    finally { setWorking(false); }
  }
  const content = <>
    <div className="management-topline"><p>创建专家配置，经检查和确认后发布给获准席位；隔离试用可选。</p><button type="button" disabled={working} onClick={() => { if (discard()) { setDirty(false); refresh(); } }}><RefreshCw size={15} aria-hidden="true" />刷新</button></div>
    <nav className="management-tabs" aria-label="能力管理分类"><button type="button" aria-current={section === 'experts' ? 'page' : undefined} onClick={() => { if (discard()) { setDirty(false); setSection('experts'); } }}>专家配置</button><button type="button" aria-current={section === 'seats' ? 'page' : undefined} onClick={() => { if (discard()) { setDirty(false); setSection('seats'); } }}>席位默认</button></nav>
    {error && <p className="resource-error" role="alert">{error}</p>}
    {!catalog && !error && <LoadingIndicator label="正在读取管理目录…" />}
    {section === 'seats' && catalog && <section className="management-seat-default"><label>席位<select aria-label="席位" value={seat} onChange={event => setSeat(event.target.value)}>{catalog.seats.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{seat && <ExpertDefaultSettings key={seat} choices={seatChoices} path={`/api/admin/seats/${encodeURIComponent(seat)}/expert-default`} title="席位默认专家" help="仅作为新会话的默认选择；不向席位授予专家使用权，也不改变业务权限。" />}</section>}
    {section === 'experts' && catalog && <div className="management-layout"><aside className="management-sidebar"><button type="button" className="primary-action" disabled={working} onClick={() => void create()}><Plus size={16} aria-hidden="true" />新建专家</button><nav aria-label="管理专家列表">{experts?.map(expert => <button type="button" key={expert.expertId} aria-current={selected === expert.expertId ? 'page' : undefined} onClick={() => { if (discard()) { setDirty(false); setSelected(expert.expertId); } }}><strong>{expert.name || '未命名专家'}</strong><span>{expert.source === 'builtin' ? '系统内置 · ' : ''}{stateLabel(expert)}</span><ExpertModeBadge modes={expert.modes} /></button>)}</nav></aside>
      <div className="management-detail">{!ready ? <LoadingIndicator label="正在读取专家配置…" /> : <><header className="management-expert-heading"><div><h3>{ready.expert.name || '未命名专家'}</h3><p><ExpertModeBadge modes={ready.expert.modes} /> {stateLabel(ready.expert)}{ready.expert.releaseVersion ? ` · 版本 ${ready.expert.releaseVersion}` : ''}</p></div>{authoring && ready.expert.source !== 'builtin' && !ready.expert.archived && <button type="button" disabled={working} onClick={() => { if (!discard()) return; close(); authoring({ kind: 'expert', targetId: ready.expert.expertId, targetName: ready.expert.name, ...(ready.draft ? { baseline: { draftRevision: ready.draft.draftRevision, digest: ready.draft.draftDigest } } : {}) }); }}>对话修改当前草稿</button>}<button type="button" disabled={working || !ready.expert.currentRevisionId} onClick={() => void create({ expertId: ready.expert.expertId, revisionId: ready.expert.currentRevisionId! })}><Copy size={16} aria-hidden="true" />复制为新专家</button></header>
        {ready.expert.source === 'builtin' ? <>
          <p className="management-info">系统内置配置由平台维护，可复制为独立组织专家。复制后需重新设置使用范围、检查并确认发布。</p>
          <h4>专业指令</h4><pre className="resource-text">{ready.current?.instructions || '使用平台通用工作能力。'}</pre>
          <h4>技能依赖</h4><ul>{ready.current?.skills.map(skill => <li key={skill.id}>{skill.name}</li>)}</ul>
          {ready.current?.allowedTools && <><h4>工具范围</h4><p>{ready.current.allowedTools.map(id => catalog.tools.find(tool => tool.id === id)?.name || id).join('、') || '无'}</p></>}
          {ready.expert.expertId.startsWith('role-') && ready.current?.modes.includes('delegated') &&
            <UsePolicy key={`${ready.expert.expertId}:${ready.expert.policy.revision}`} expertId={ready.expert.expertId} value={ready.expert.policy} catalog={catalog} changed={refresh} />}
        </> : <ExpertEditor key={`${ready.expert.expertId}:${ready.draft?.draftRevision}`} detail={ready} catalog={catalog} candidates={candidates} dirtyChanged={setDirty} changed={refresh} />}
      </>}</div></div>}
  </>;
  return embedded ? <section className="capability-management-embedded" aria-labelledby="administrator-experts-title"><h2 id="administrator-experts-title">专家管理</h2>{content}</section> : <Panel title="专家管理" className="capability-management-panel" close={() => { if (!working && discard()) close(); }}>{content}</Panel>;
}

function ExpertEditor({ detail, catalog, candidates, dirtyChanged, changed }: { detail: ManagedExpertDetail; catalog: CapabilityManagementCatalog; candidates: ExpertSummary[]; dirtyChanged: (dirty: boolean) => void; changed: () => void }) {
  const { api, storageKey } = useApi();
  const draft = detail.draft;
  const [content, setContent] = useState<ExpertDraftContent>(draft?.content || { name: '', description: '', instructions: '', skillIds: [], allowedTools: [] });
  const [tab, setTab] = useState<'edit' | 'check' | 'history' | 'policy'>('edit');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [latest, setLatest] = useState<ExpertDraft>();
  const [notes, setNotes] = useState('');
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [acceptedRiskCodes, setAcceptedRiskCodes] = useState<string[]>([]);
  const [validation, setValidation] = useState<ExpertValidation>();
  const [impact, setImpact] = useState<ExpertImpact>();
  const [reason, setReason] = useState('');
  const [revisionTarget, setRevisionTarget] = useState('');
  const [lifecycle, setLifecycle] = useState<'disable' | 'enable' | 'archive' | 'ban-impact'>('disable');
  const [historyId, setHistoryId] = useState('');
  const interactive = (content.modes ?? ['interactive']).includes('interactive');
  const delegated = content.modes?.includes('delegated') ?? false;
  const dirty = JSON.stringify(content) !== JSON.stringify(draft?.content);
  const url = `${root}/${encodeURIComponent(detail.expert.expertId)}`;
  const checks = validation || detail.validations.find(item => item.draftDigest === draft?.draftDigest);
  const valid = checks?.valid && checks.draftDigest === draft?.draftDigest;
  const trial = detail.trials.find(item => item.draftDigest === draft?.draftDigest && item.validationId === checks?.validationId && item.status === 'succeeded' && item.confirmedAt && item.evidence?.success && item.decision?.approved !== false);
  function edit(value: ExpertDraftContent) { setContent(value); dirtyChanged(JSON.stringify(value) !== JSON.stringify(draft?.content)); setNotice(''); }
  async function run(action: () => Promise<void>) { if (working) return; setWorking(true); setError(''); setNotice(''); try { await action(); } catch (error) { setError(message(error)); } finally { setWorking(false); } }
  async function save() {
    if (!draft) return;
    await run(async () => { await api<ExpertDraft>(`${url}/draft`, { expectedDraftRevision: draft.draftRevision, content }, 'PUT'); dirtyChanged(false); setNotice('草稿已保存，已发布会话不受影响。'); changed(); });
  }
  async function readLatest() { await run(async () => { const value = await api<ManagedExpertDetail>(url); if (value.draft) setLatest(value.draft); }); }
  async function validate() {
    if (!draft || dirty) return;
    await run(async () => { const value = await api<ExpertValidation>(`${url}/validate`, { expectedDraftRevision: draft.draftRevision }); setValidation(value); setNotice(value.valid ? '配置检查通过，可确认发布。' : '配置检查未通过，请处理下列问题。'); changed(); });
  }
  async function publish() {
    if (!draft || !checks || !publishConfirmed || dirty) return;
    const input = { expectedDraftRevision: draft.draftRevision, expectedCurrentRevisionId: detail.expert.currentRevisionId, validationId: checks.validationId, ...(trial ? { trialId: trial.trialId } : {}), releaseNotes: notes, acceptedRiskCodes };
    const action = sessionAction(storageKey(`expert-publish:${detail.expert.expertId}`), input);
    await run(async () => { const value = await api<ExpertPublication>(`${url}/publish`, { ...input, clientActionId: action.id }); action.complete(); setNotes(''); setPublishConfirmed(false); setNotice(`版本 ${value.releaseVersion} 已发布；已有会话继续原配置。`); changed(); });
  }
  async function restoreHistory() {
    if (!draft || !historyId || dirty) return;
    await run(async () => {
      const previous = await api<{content: ExpertDraftContent}>(`${url}/revisions/${encodeURIComponent(historyId)}`);
      await api<ExpertDraft>(`${url}/draft`, { expectedDraftRevision: draft.draftRevision, content: previous.content }, 'PUT');
      dirtyChanged(false); setNotice('历史内容已保存为当前工作草稿，请重新检查并确认发布；试用可选。'); changed();
    });
  }
  async function previewImpact() { await run(async () => { setImpact(await api<ExpertImpact>(`${url}/impact`)); }); }
  async function applyLifecycle() {
    if (!impact || !reason.trim() || lifecycle === 'ban-impact') return;
    const input = { expectedCurrentRevisionId: detail.expert.currentRevisionId, expectedStateRevision: detail.expert.stateRevision, action: lifecycle, ...(revisionTarget ? { revisionId: revisionTarget } : {}), reason };
    const action = sessionAction(storageKey(`expert-lifecycle:${detail.expert.expertId}`), input);
    await run(async () => { await api<ManagedExpertDetail>(`${url}/lifecycle`, { ...input, clientActionId: action.id }); action.complete(); setImpact(undefined); setReason(''); setNotice('状态已更新；不会自动重放工作。'); changed(); });
  }
  return <><nav className="management-tabs" aria-label="专家配置分类">{([['edit', '编辑配置'], ['check', '检查与试用'], ['history', '发布历史'], ['policy', '使用范围']] as const).map(([id, label]) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>)}</nav>
    {error && !impact && <div className="resource-error" role="alert"><p>{error}</p>{tab === 'edit' && <button type="button" disabled={working} onClick={() => void readLatest()}>查看最新草稿</button>}</div>}{notice && <p className="management-info" role="status">{notice}</p>}
    {tab === 'edit' && <form className="expert-editor" onSubmit={event => { event.preventDefault(); void save(); }}><fieldset disabled={working || detail.expert.archived}><label>专家名称<input aria-label="专家名称" required maxLength={120} value={content.name} onChange={event => edit({ ...content, name: event.target.value })} /></label><label>简介<textarea aria-label="简介" required maxLength={1000} rows={2} value={content.description} onChange={event => edit({ ...content, description: event.target.value })} /></label><label>专业指令<textarea aria-label="专业指令" required maxLength={16000} rows={10} value={content.instructions} onChange={event => edit({ ...content, instructions: event.target.value })} /></label>
      <ExpertModeFields content={content} edit={edit} />
      <fieldset><legend>技能依赖</legend><p className="resource-help">选择内置技能或已发布技能修订。发布新技能不会自动更新此处已固定的依赖。</p>{catalog.skills.map(skill => <label className="management-check" key={`${skill.id}:${skill.revisionId || 'builtin'}`}><input type="checkbox" checked={skill.packageDigest ? content.skillRefs?.some(ref => ref.skillId === skill.id && ref.revisionId === skill.revisionId) || false : content.skillIds.includes(skill.id)} onChange={event => skill.packageDigest && skill.revisionId ? edit({ ...content, skillRefs: event.target.checked ? [...(content.skillRefs || []).filter(ref => ref.skillId !== skill.id), { skillId: skill.id, revisionId: skill.revisionId!, packageDigest: skill.packageDigest! }] : (content.skillRefs || []).filter(ref => ref.skillId !== skill.id) }) : edit({ ...content, skillIds: event.target.checked ? [...content.skillIds, skill.id] : content.skillIds.filter(id => id !== skill.id) })} /><span><strong>{skill.name}</strong><small>{skill.description}{skill.packageDigest ? ' · 固定所选发布修订；技能试用非前置条件' : ''}</small></span></label>)}{content.skillRefs?.filter(ref => !catalog.skills.some(skill => skill.id === ref.skillId && skill.revisionId === ref.revisionId)).map(ref => <p key={ref.skillId}>已固定的历史技能修订：{ref.skillId}<button type="button" onClick={() => edit({ ...content, skillRefs: content.skillRefs?.filter(item => item.skillId !== ref.skillId) })}>移除依赖</button></p>)}</fieldset>
      <fieldset><legend>工具范围</legend><p className="resource-help">此处勾选原有工具；连接器动作在下方单独选择。</p>{([['read', '读取'], ['files', '文件作业'], ['business', '业务动作']] as const).map(([group, title]) => <div className="management-tool-group" key={group}><h4>{title}</h4>{catalog.tools.filter(tool => tool.group === group).map(tool => <label className="management-check" key={tool.id}><input type="checkbox" checked={content.allowedTools.includes(tool.id)} disabled={delegated && !interactive && tool.subagentTier === 4 && !content.allowedTools.includes(tool.id)} onChange={event => edit({ ...content, allowedTools: event.target.checked ? [...content.allowedTools, tool.id] : content.allowedTools.filter(id => id !== tool.id) })} /><span>{tool.name}{delegated && <ToolTier tier={tool.subagentTier} dual={interactive} id={tool.id} />}{tool.requiresFileEnvironment && <small>运行时需要文件执行环境</small>}</span></label>)}</div>)}</fieldset>
      <ExpertTeamFields content={content} edit={edit} candidates={candidates} expertId={detail.expert.expertId} />
      <fieldset><legend>连接器依赖</legend><p className="resource-help">选择已开放的具体连接与动作。连接器权限和本人凭证在每次调用时核对。</p>{(catalog.connectors || []).filter(connection => connection.kind === 'mcp' && connection.state === 'enabled').map(connection => <div className="management-tool-group" key={connection.connectorId}><h4>{connection.name}</h4>{connection.tools.filter(tool => tool.available).map(tool => {
        const checked = content.connectorRequirements?.some(ref => ref.connectorId === connection.connectorId && ref.actions.some(action => action.name === tool.name && action.contractDigest === tool.contractDigest)) || false;
        return <label className="management-check" key={`${tool.name}:${tool.contractDigest}`}><input type="checkbox" checked={checked} disabled={delegated && !interactive && !checked} onChange={event => {
        const previous = content.connectorRequirements || [];
        const actions = previous.find(ref => ref.connectorId === connection.connectorId)?.actions.filter(action => action.name !== tool.name) || [];
        if (event.target.checked) actions.push({ name: tool.name, contractDigest: tool.contractDigest });
        edit({ ...content, connectorRequirements: [...previous.filter(ref => ref.connectorId !== connection.connectorId), ...(actions.length ? [{ connectorId: connection.connectorId, actions }] : [])] });
      }} /><span><strong>{tool.name}</strong>{delegated && <ToolTier tier={4} dual={interactive} />}{tool.description && <small>{tool.description}</small>}</span></label>; })}</div>)}{content.connectorRequirements?.flatMap(ref => ref.actions.filter(action => !(catalog.connectors || []).some(connection => connection.connectorId === ref.connectorId && connection.state === 'enabled' && connection.tools.some(tool => tool.available && tool.name === action.name && tool.contractDigest === action.contractDigest))).map(action => <p key={`${ref.connectorId}:${action.name}`}>已固定但当前不可选的连接动作：{(catalog.connectors || []).find(connection => connection.connectorId === ref.connectorId)?.name || ref.connectorId} · {action.name}<button type="button" onClick={() => edit({ ...content, connectorRequirements: content.connectorRequirements?.flatMap(item => item.connectorId !== ref.connectorId ? [item] : item.actions.filter(value => value.name !== action.name).length ? [{ ...item, actions: item.actions.filter(value => value.name !== action.name) }] : []) })}>移除连接动作</button></p>))}</fieldset>
      <div className="management-actions"><button type="submit" className="primary-action" disabled={!dirty || !draft}>{working ? '保存中…' : '保存草稿'}</button><span>{dirty ? '有未保存修改' : '草稿已保存'}</span></div></fieldset>
      {latest && <section className="management-compare"><h4>最新草稿（只读）</h4><dl><dt>名称</dt><dd>{latest.content.name}</dd><dt>简介</dt><dd>{latest.content.description}</dd></dl><pre>{latest.content.instructions}</pre><DelegationSummary content={latest.content} candidates={candidates} /><p>本地修改已保留。使用最新草稿会放弃当前输入。</p><button type="button" onClick={() => { dirtyChanged(false); changed(); }}>放弃修改，使用最新草稿</button></section>}
    </form>}
    {tab === 'check' && <section className="expert-checks"><p className="resource-help">{interactive ? '保存配置后检查。隔离试用可使用合成或脱敏输入，启动后会调用模型。' : '保存后可检查并发布；纯子专家通过专家团委派运行。'}</p><button type="button" disabled={working || dirty || !draft || detail.expert.archived} onClick={() => void validate()}>检查配置</button>{dirty && <p role="status">请先保存草稿。</p>}{checks && <><h4>{checks.valid ? '检查通过' : '检查未通过'}</h4><ul className="management-issues">{checks.issues.map((issue, index) => <li key={`${issue.code}:${index}`} className={issue.severity === 'error' ? 'resource-error' : ''}>{issue.message}</li>)}</ul>{checks.issues.length === 0 && <p>未发现配置问题。</p>}{checks.issues.filter(issue => issue.severity === 'warning').map(issue => <label className="management-check" key={issue.code}><input type="checkbox" checked={acceptedRiskCodes.includes(issue.code)} onChange={event => setAcceptedRiskCodes(event.target.checked ? [...acceptedRiskCodes, issue.code] : acceptedRiskCodes.filter(code => code !== issue.code))} /><span>我已了解：{issue.message}</span></label>)}</>}
      {draft && (interactive || detail.trials.length > 0) && <ExpertTrial interactive={interactive} expertId={detail.expert.expertId} draft={draft} validation={checks} disabled={!valid || dirty || detail.expert.archived} trials={detail.trials} changed={changed} />}
      <section className="expert-publish"><h4>发布专家</h4><p>新会话将使用新版本，已有会话保持原配置。</p><label>发布说明<textarea aria-label="发布说明" value={notes} rows={3} maxLength={2000} disabled={working} onChange={event => setNotes(event.target.value)} /></label><label className="management-check"><input type="checkbox" checked={publishConfirmed} onChange={event => setPublishConfirmed(event.target.checked)} disabled={working} /><span>我已核对配置和使用范围，确认发布。</span></label><p className="resource-help">试用用于验证效果，不影响发布。</p><button type="button" className="primary-action" disabled={working || dirty || !valid || checks?.issues.some(issue => issue.severity === 'warning' && !acceptedRiskCodes.includes(issue.code)) || !publishConfirmed || !notes.trim() || detail.expert.archived || detail.expert.policy.mode === 'none' || detail.expert.policy.mode === 'seats' && !detail.expert.policy.seatIds.length} onClick={() => void publish()}>发布新版本</button></section>
    </section>}
    {tab === 'history' && <section className="expert-history"><h4>发布历史</h4>{!detail.publications.length && <p>尚未发布。</p>}{detail.publications.map(publication => <article key={publication.publicationId}><h4>版本 {publication.releaseVersion}</h4><p>{publication.releaseNotes}</p><small>{new Date(publication.publishedAt).toLocaleString()}</small><button type="button" onClick={() => setHistoryId(publication.revisionId)} disabled={working}>查看差异</button></article>)}<h4>版本差异</h4><label>历史版本<select aria-label="历史版本" value={historyId} onChange={event => setHistoryId(event.target.value)}><option value="">选择要核对的版本</option>{detail.publications.map(item => <option key={item.publicationId} value={item.revisionId}>{item.releaseVersion}</option>)}</select></label>{historyId && <RevisionComparison key={historyId} candidates={candidates} catalog={catalog} expertId={detail.expert.expertId} revisionId={historyId} current={draft?.content} />}{historyId && <button type="button" disabled={working || dirty} onClick={() => void restoreHistory()}>确认将所选历史内容保存为工作草稿</button>}<h4>操作记录</h4><ul className="management-audit">{detail.audit.map(item => <li key={item.auditId}><strong>{item.action}</strong><span>{new Date(item.createdAt).toLocaleString()}</span>{typeof item.details === 'object' && item.details !== null && 'reason' in item.details && typeof item.details.reason === 'string' && <span className="audit-reason">原因：{item.details.reason}</span>}</li>)}</ul></section>}
    {tab === 'policy' && <><UsePolicy key={detail.expert.policy.revision} expertId={detail.expert.expertId} value={detail.expert.policy} catalog={catalog} changed={changed} />
      <section className="expert-lifecycle"><h4>状态管理</h4><p>普通停用阻止新工作，已接受的请求可按原配置收尾；恢复只解除普通停用。</p>
        <label>操作<select aria-label="操作" value={lifecycle} disabled={working} onChange={event => { setLifecycle(event.target.value as typeof lifecycle); setRevisionTarget(''); }}>
          <option value="disable">普通停用</option><option value="enable">恢复启用</option><option value="archive">归档</option><option value="ban-impact">紧急封禁影响（只读）</option>
        </select></label>
        <label>影响范围<select aria-label="影响范围" value={revisionTarget} disabled={working || lifecycle === 'archive' || lifecycle === 'ban-impact'} onChange={event => setRevisionTarget(event.target.value)}>
          <option value="">整个专家</option>{detail.publications.map(item => <option value={item.revisionId} key={item.publicationId}>版本 {item.releaseVersion}</option>)}
        </select></label>
        {lifecycle !== 'ban-impact' && <label>操作原因<textarea aria-label="操作原因" value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} /></label>}
        <button type="button" disabled={lifecycle !== 'ban-impact' && !reason.trim()} aria-disabled={working || undefined} onClick={() => void previewImpact()}>预览影响</button>
        {impact && <Panel title={lifecycle === 'ban-impact' ? '紧急封禁影响（只读）' : '确认专家状态变更'} close={() => { if (!working) setImpact(undefined); }}>
        <div className="management-impact">
          {error && <p className="resource-error" role="alert">{error}</p>}
          <strong>{detail.expert.name} · {revisionTarget ? `版本 ${detail.publications.find(item => item.revisionId === revisionTarget)?.releaseVersion}` : '整个专家'}</strong>
          <p>活跃请求：{impact.activeRequests} · 默认引用：{impact.defaultReferences} · 依赖专家：{impact.dependentExperts ?? '未知'}</p>
          <p>依赖专家数统计在最新发布版本中绑定此专家的主专家。{lifecycle === 'enable' ? '恢复后，获准席位可再次委派相应版本。' : lifecycle === 'ban-impact' ? '紧急封禁将中止使用相应版本的活跃请求，阻止后续委派。封禁操作由运维命令执行。' : '停用或归档后，涉及受限版本的专家团将无法委派该成员，已接受的请求可收尾。'}</p>
          {lifecycle !== 'ban-impact' && <button type="button" disabled={working || !reason.trim()} onClick={() => void applyLifecycle()}>确认{lifecycle === 'disable' ? '停用' : lifecycle === 'enable' ? '恢复' : '归档'}</button>}
        </div>
      </Panel>}</section>
    </>}
  </>;
}

function UsePolicy({ expertId, value, catalog, changed }: { expertId: string; value: ExpertUsePolicy; catalog: CapabilityManagementCatalog; changed: () => void }) {
  const { api, storageKey } = useApi();
  const [mode, setMode] = useState(value.mode);
  const [seats, setSeats] = useState(value.seatIds);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    const input = { expectedRevision: value.revision, mode, seatIds: mode === 'seats' ? seats : [] };
    const action = sessionAction(storageKey(`expert-policy:${expertId}`), input);
    setWorking(true); setError('');
    try { await api<ExpertUsePolicy>(`${root}/${encodeURIComponent(expertId)}/policy`, { ...input, clientActionId: action.id }, 'PUT'); action.complete(); changed(); }
    catch (error) { setError(message(error)); }
    finally { setWorking(false); }
  }
  return <section className="expert-policy"><h4>席位使用范围</h4><p>新专家默认未开放。此设置只控制专家使用，不增加任何业务权限；账号拒绝仍然优先。</p><label>开放方式<select aria-label="开放方式" value={mode} disabled={working} onChange={event => setMode(event.target.value as typeof mode)}><option value="none">暂不开放</option><option value="all">全部获准业务席位</option><option value="seats">指定席位</option></select></label>{mode === 'seats' && <fieldset disabled={working}><legend>选择获准席位</legend>{catalog.seats.map(seat => <label className="management-check" key={seat.id}><input type="checkbox" checked={seats.includes(seat.id)} onChange={event => setSeats(event.target.checked ? [...seats, seat.id] : seats.filter(id => id !== seat.id))} /><span>{seat.name}</span></label>)}</fieldset>}{error && <p className="resource-error" role="alert">{error} 请刷新管理目录核对最新范围，本地选择仍保留。</p>}<button type="button" disabled={working} onClick={() => void save()}>{working ? '保存中…' : '保存使用范围'}</button></section>;
}

function RevisionComparison({ expertId, revisionId, current, catalog, candidates }: { candidates: ExpertSummary[]; expertId: string; revisionId: string; current?: ExpertDraftContent; catalog: CapabilityManagementCatalog }) {
  const { api } = useApi();
  const [value, setValue] = useState<ExpertDraftContent>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<{ content: ExpertDraftContent }>(`${root}/${encodeURIComponent(expertId)}/revisions/${encodeURIComponent(revisionId)}`).then(result => { if (active) setValue(result.content); }).catch(error => { if (active) setError(message(error)); });
    return () => { active = false; };
  }, [api, expertId, revisionId]);
  return <div className="management-compare">{error ? <p role="alert" className="resource-error">{error}</p> : !value ? <LoadingIndicator label="正在读取历史配置…" /> : <>{(['name', 'description', 'instructions'] as const).map(field => <section key={field}><h5>{({ name: '名称', description: '简介', instructions: '专业指令' })[field]}{current && value[field] !== current[field] ? ' · 已变化' : ''}</h5><div className="management-diff"><div><strong>历史版本</strong><pre>{value[field]}</pre></div><div><strong>当前草稿</strong><pre>{current?.[field] || '（无草稿）'}</pre></div></div></section>)}{(['skillIds', 'allowedTools'] as const).map(field => <section key={field}><h5>{field === 'skillIds' ? '技能依赖' : '工具范围'}{current && JSON.stringify(value[field]) !== JSON.stringify(current[field]) ? ' · 已变化' : ''}</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong><p>{content?.[field].map(id => (field === 'skillIds' ? catalog.skills : catalog.tools).find(item => item.id === id)?.name || id).join('、') || '无'}</p></div>)}</div></section>)}<section><h5>运行模式与专家团</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong>{content && <DelegationSummary content={content} candidates={candidates} />}</div>)}</div></section><section><h5>连接器依赖{current && JSON.stringify(value.connectorRequirements || []) !== JSON.stringify(current.connectorRequirements || []) ? ' · 已变化' : ''}</h5><div className="management-diff">{[value, current].map((content, index) => <div key={index}><strong>{index ? '当前草稿' : '历史版本'}</strong>{content?.connectorRequirements?.length ? content.connectorRequirements.map(ref => <p key={ref.connectorId}>{catalog.connectors?.find(connection => connection.connectorId === ref.connectorId)?.name || ref.connectorId} · {ref.actions.map(action => action.name).join('、')}</p>) : <p>无</p>}</div>)}</div></section></>}</div>;
}
