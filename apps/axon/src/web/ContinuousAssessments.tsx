import { LoadingIndicator } from './LoadingIndicator';
import { renderAssessment } from '../contracts/assessment-render';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Activity, ArrowLeft, History, MessageSquare, RefreshCw, Search } from 'lucide-react';
import type { AnalysisUpdate, ContinuousRound, ContinuousRoundDetail } from '../contracts/continuous';
import type { BackgroundPage, InboxHandlingResult } from '../contracts/background';
import type { WorkbenchItem } from '../contracts/workbench';
import { ContextEvidence } from './ContextEvidence';
import { InformationContinuation } from './InformationContinuation';
import { InformationFiles, InformationPagination, InformationText, informationTime, jobLabels, useInformationQuery } from './information-ui';
import { InboxHandlingControl } from './Inbox';
import { Panel } from './Resources';

export type ContinuousDiscussion = Pick<ComponentProps<typeof InformationContinuation>, 'tasks' | 'workspaces' | 'prepared' | 'openSession'>;
const changes = { initial: '首次研判', changed: '判断有变化', unchanged: '无实质变化', retracted: '撤回旧判断', uncertain: '依据不足' };
function version(round: ContinuousRound) { return round.jobId.slice(0, 8); }
const coverageLabels = { assessed: '已评估', unrelated: '已核验无关联', uncertain: '关联待核实' };
export function ContinuousCoverage({ update, taskId }: { update?: AnalysisUpdate; taskId?: string }) {
  if (!update) return null;
  const coverage = update.taskCoverage;
  if (!coverage) return <p className="resource-help">此历史版本未记录任务覆盖清单。</p>;
  const items = taskId ? coverage.filter(item => item.taskId === taskId) : coverage;
  return <details className="continuous-coverage" aria-label="任务核验范围">
    <summary>{taskId ? '本任务核验情况' : `任务核验范围 · ${coverage.length} 个任务`}{!taskId && coverage.some(item => item.status === 'uncertain') ? ` · ${coverage.filter(item => item.status === 'uncertain').length} 个待核实` : ''}</summary>
    {items.length ? <ul>{items.map(item => <li key={item.taskId}><strong>{item.taskTitle} · {coverageLabels[item.status]}</strong><p>{item.reason}</p><small className="resource-help">依据任务说明版本 {item.taskRevision}</small></li>)}</ul> : <p className="resource-help">{taskId ? '本轮未列出此任务，不能据此认定没有影响。' : '本轮任务覆盖清单为空。'}</p>}
    <p className="resource-help">核验情况仅对应本轮资料；已评估不等于受到影响，待核实不等于没有影响。</p>
  </details>;
}
export function ContinuousStatus({ round }: { round: ContinuousRound }) {
  return <div className="continuous-status"><span>资料截至 {informationTime(round.batch.inputCutoff)}</span><span>{round.streamState === 'paused' ? '分析已暂停，保留上次结果' : round.streamState === 'retired' ? '历史配置，已停止接收新输入' : round.pendingInputs ? `仍有 ${round.pendingInputs} 条输入待研判` : '本批已处理；不代表所有来源的实时快照'}</span>{round.publication !== 'published' && <span>{round.publication === 'unpublished' ? '未能发布研判' : round.publication === 'superseded' ? '任务说明已更新，等待重评' : jobLabels[round.status]}</span>}{round.pauseReason && <span className="resource-error">{round.pauseReason}</span>}{round.latestJobId && round.latestJobId !== round.jobId && <span>配置已发布后续轮次；后续轮次不一定复核本任务。</span>}{round.error && <span className="resource-error">{round.error.message}</span>}</div>;
}
function RoundBody({ round, taskId }: { round: ContinuousRoundDetail; taskId?: string }) {
  const update = round.update?.taskUpdates.find(item => item.taskId === taskId);
  return <><p className="resource-help">{round.streamName} · 版本 {version(round)} · 发布于 {informationTime(round.publishedAt)}</p>{update && <p className="continuous-change"><strong>{changes[update.change]} · 本次变化理由</strong><br />{update.reason}</p>}{!taskId && round.update?.taskUpdates.map(item => <p className="continuous-change" key={item.taskId}><strong>{item.taskTitle} · {changes[item.change]}</strong> · {item.reason}</p>)}{!taskId && round.update?.unassigned.reason && <p>{round.update.unassigned.reason}</p>}<ContinuousCoverage update={round.update} taskId={taskId} /><InformationText evidence={round.queryMessages}>{(taskId&&round.update?renderAssessment(round.update,taskId):undefined)??round.text??'此版本没有最终文字答复。'}</InformationText>{!!round.update?.uncertainties.length && <section><h4>仍需核实</h4><ul>{round.update.uncertainties.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}<ContinuousStatus round={round} /></>;
}
export function ContinuousRoundView({ jobId, taskId, visible, discussion, latest, selectLatest, onOpenMap, initialDiscuss = false }: { jobId: string; taskId?: string; visible: boolean; discussion: ContinuousDiscussion; latest?: ContinuousRound; selectLatest?: () => void; onOpenMap?: () => void; initialDiscuss?: boolean }) {
  const detail = useInformationQuery<ContinuousRoundDetail>(`/api/continuous/rounds/${encodeURIComponent(jobId)}`, visible);
  const [discuss, setDiscuss] = useState(initialDiscuss);
  const subsequent = useInformationQuery<BackgroundPage<ContinuousRound>>(detail.data && !taskId ? `/api/continuous/rounds?epochId=${encodeURIComponent(detail.data.epochId)}&offset=0&limit=1` : undefined, visible);
  const newest = latest || subsequent.data?.items[0];
  const [linkedVersion, setLinkedVersion] = useState<string>();
  return <section className="continuous-round" aria-label="固定版本研判">
    {newest && newest.jobId !== jobId && <p className="continuous-new" role="status">有新研判可查看。当前仍为版本 {jobId.slice(0, 8)}。<button onClick={() => selectLatest ? selectLatest() : setLinkedVersion(newest.jobId)}>查看新研判</button></p>}
    {detail.error && <p className="resource-error" role="alert">{detail.error}<button onClick={detail.refresh}>重新读取研判</button></p>}
    {!detail.data && !detail.error && <LoadingIndicator label="正在读取固定版本…" />}
    {detail.data && !detail.denied && <><RoundBody round={detail.data} taskId={taskId} />{detail.data.processingText && <details className="information-original"><summary>处理中说明（非最终结论）</summary><InformationText evidence={detail.data.queryMessages}>{detail.data.processingText}</InformationText></details>}<ContextEvidence messages={detail.data.queryMessages} onOpenMap={onOpenMap} />{detail.data.inputs && <details className="information-original"><summary>本批原始输入与附件 · {detail.data.inputs.length} 条</summary>{detail.data.inputs.map(input => <section key={input.id}>{input.kind === 'task_revision' ? <><h4>任务说明修订 · {input.task.title}</h4><p>任务版本 {input.task.revision}</p><InformationText>{input.task.goal}</InformationText></> : input.event && <><h4>{input.event.title}</h4><p className="resource-help">{input.event.sourceId} · 接收于 {informationTime(input.event.receivedAt)}{input.event.occurredAt ? ` · 业务时间 ${informationTime(input.event.occurredAt)}` : ' · 来源未提供业务时间'}</p><InformationText>{input.event.text}</InformationText><InformationFiles files={input.event.files} base={`/api/continuous/rounds/${encodeURIComponent(jobId)}/files`} /></>}</section>)}</details>}<button aria-expanded={discuss} onClick={() => setDiscuss(value => !value)}><MessageSquare size={16} aria-hidden="true" />讨论此版本</button><div hidden={!discuss}><p className="resource-help">引用固定版本 {version(detail.data)}，在本席位私有对话中接续。私有讨论不会自动更改公共研判。</p><InformationContinuation conversationOnly key={jobId} scope={`continuous:${jobId}:${taskId || ''}`} visible={visible && discuss} base={`/api/continuous/rounds/${encodeURIComponent(jobId)}`} fixedTaskId={taskId} preferredTaskIds={detail.data.update?.taskUpdates.map(item => item.taskId)} files={[]} resultFiles={[]} {...discussion} changed={detail.refresh} /></div></>}
    {linkedVersion && visible && <Panel title="后续研判" close={() => setLinkedVersion(undefined)}><ContinuousRoundView key={linkedVersion} jobId={linkedVersion} visible={visible} discussion={discussion} onOpenMap={() => { setLinkedVersion(undefined); onOpenMap?.(); }} /></Panel>}
  </section>;
}
function AssessmentCard({ round, taskId, taskRevision, visible, open }: { round: ContinuousRound; taskId: string; taskRevision?: number; visible: boolean; open: (round: ContinuousRound, mode: 'evidence' | 'history' | 'discuss') => void }) {
  const detail = useInformationQuery<ContinuousRoundDetail>(`/api/continuous/rounds/${encodeURIComponent(round.jobId)}`, visible);
  const update = round.update?.taskUpdates.find(item => item.taskId === taskId);
  const [expanded, setExpanded] = useState(false);
  const conclusion = (detail.data?.update ? renderAssessment(detail.data.update, taskId) : undefined) ?? detail.data?.text ?? '';
  return <article className="continuous-card"><header><h3>{round.streamName}</h3><span>版本 {version(round)}</span></header>{detail.denied ? <p role="status">此研判目前不可读取。</p> : <>{update && <><p className="continuous-change"><strong>{changes[update.change]}</strong> · {update.reason}</p><p className="resource-help">依据任务说明版本 {update.taskRevision}{taskRevision !== undefined && update.taskRevision !== taskRevision ? ' · 任务说明已更新，等待重新研判' : ''}</p></>}{detail.data ? <div className="continuous-conclusion"><InformationText evidence={detail.data.queryMessages}>{expanded || conclusion.length <= 480 ? conclusion : `${conclusion.slice(0, 480)}…`}</InformationText>{conclusion.length > 480 && <button className="task-assessment-more" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起研判' : '展开研判'}</button>}</div> : !detail.error && <LoadingIndicator label="正在读取结论…" />}<ContinuousCoverage update={round.update} taskId={taskId} /><ContinuousStatus round={round} /><div className="information-actions"><button onClick={() => open(round, 'evidence')}><Search size={15} aria-hidden="true" />查看依据</button><button onClick={() => open(round, 'history')}><History size={15} aria-hidden="true" />研判历史</button><button onClick={() => open(round, 'discuss')}><MessageSquare size={15} aria-hidden="true" />讨论此版本</button></div></>}{detail.error && <p className="resource-error" role="alert">{detail.error}<button onClick={detail.refresh}>重试读取结论</button></p>}</article>;
}
export function TaskAssessments({ taskId, taskRevision, visible, discussion, fallback }: { taskId: string; taskRevision?: number; visible: boolean; discussion: ContinuousDiscussion; fallback?: ReactNode }) {
  const current = useInformationQuery<{ items: ContinuousRound[] }>(`/api/tasks/${encodeURIComponent(taskId)}/continuous`, visible);
  const [selection, setSelection] = useState<{ round: ContinuousRound; mode: 'evidence' | 'history' | 'discuss' }>();
  const [offset, setOffset] = useState(0);
  const history = useInformationQuery<BackgroundPage<ContinuousRound>>(selection ? `/api/continuous/rounds?${new URLSearchParams({ taskId, epochId: selection.round.epochId, offset: String(offset), limit: '10' })}` : undefined, visible && selection?.mode === 'history');
  const latest = current.data?.items.find(item => item.epochId === selection?.round.epochId);
  if (current.data?.items.length === 0 && !current.error && fallback) return fallback;
  return <section className="task-assessments" aria-label="当前研判"><header className="task-description-heading"><h2>当前研判</h2><button onClick={current.refresh}><RefreshCw size={15} aria-hidden="true" />刷新研判</button></header>{current.error && <p className="resource-error" role="alert">{current.error}</p>}{!current.data && !current.error && <LoadingIndicator label="正在读取获准研判…" />}{current.data?.items.length === 0 && <p className="resource-help">暂无可读取的已发布研判。</p>}{current.data?.items.map(round => <AssessmentCard key={round.epochId} round={round} taskId={taskId} taskRevision={taskRevision} visible={visible} open={(item, mode) => { setSelection({ round: item, mode }); setOffset(0); }} />)}
    {visible && selection && !current.denied && <Panel dismissOnBackdrop title={selection.mode === 'history' ? '研判历史' : selection.mode === 'discuss' ? '讨论固定版本' : '研判与依据'} close={() => setSelection(undefined)}>{selection.mode === 'history' && <div className="continuous-history"><p>每轮保留独立版本；未复核本任务的轮次不代表没有变化。</p>{history.error && <p className="resource-error" role="alert">{history.error}</p>}{history.data?.items.map(round => <button key={round.jobId} aria-pressed={round.jobId === selection.round.jobId} onClick={() => setSelection({ round, mode: 'history' })}>{informationTime(round.publishedAt || round.createdAt)} · {version(round)} · {round.publication === 'published' ? '已发布' : '未发布'}</button>)}<InformationPagination page={history.data} change={setOffset} /></div>}<ContinuousRoundView key={selection.round.jobId} jobId={selection.round.jobId} taskId={taskId} visible={visible} discussion={discussion} latest={latest} selectLatest={() => latest && setSelection({ round: latest, mode: selection.mode })} onOpenMap={() => setSelection(undefined)} initialDiscuss={selection.mode === 'discuss'} /></Panel>}
  </section>;
}
export function ContinuousRecords({ visible, discussion, selectedId, select }: { visible: boolean; discussion: ContinuousDiscussion; selectedId: string; select: (id: string) => void }) {
  const [offset, setOffset] = useState(0);
  const list = useInformationQuery<BackgroundPage<ContinuousRound>>(`/api/continuous/rounds?offset=${offset}&limit=25`, visible);
  return <section className="continuous-records" hidden={!visible} aria-label="研判记录"><div className="information-toolbar"><button onClick={list.refresh}><RefreshCw size={16} aria-hidden="true" />刷新研判记录</button></div>{list.error && <p className="resource-error" role="alert">{list.error}</p>}<ul className="information-timeline">{list.data?.items.map(round => <li key={round.jobId}><button onClick={() => select(round.jobId)}><strong>{round.streamName}</strong> · 版本 {version(round)} · {informationTime(round.publishedAt || round.createdAt)}</button><span>{round.update?.taskUpdates.length ? `涉及 ${round.update.taskUpdates.length} 个任务` : '未关联任务'} · {round.update?.taskUpdates.some(item => item.significant) || round.update?.unassigned.significant ? '重要变化' : '静默更新'}</span><ContinuousStatus round={round} /></li>)}</ul>{!list.data && !list.error && <LoadingIndicator label="正在读取研判记录…" />}{list.data?.items.length === 0 && <p className="information-empty">暂无获准的研判记录。</p>}<InformationPagination page={list.data} change={setOffset} />{visible && selectedId && !list.denied && <Panel title="研判记录详情" close={() => select('')}><ContinuousRoundView key={selectedId} jobId={selectedId} visible={visible} discussion={discussion} onOpenMap={() => select('')} /></Panel>}</section>;
}

export function ContinuousNotification({ deliveryId, jobId, item, visible, discussion, close, changed, onHandled }: { deliveryId: string; jobId: string; item?: WorkbenchItem; visible: boolean; discussion: ContinuousDiscussion; close: () => void; changed: () => void; onHandled?: (info: { id: string; state: 'pending' | 'completed'; revision: number }) => void }) {
  const handling = useInformationQuery<InboxHandlingResult>(`/api/inbox/${encodeURIComponent(deliveryId)}/handling`, visible);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (visible) heading.current?.focus(); }, [visible, deliveryId]);
  const taskTitles = item?.tasks.map(task => task.title).filter(Boolean).join('、');
  return <section hidden={!visible} className="information-detail continuous-notification-detail" aria-label="重要研判提醒">
    <div className="detail-shell">
      <header className="detail-header">
        <div className="detail-header-bar">
          <button className="information-back text-action" onClick={close}><ArrowLeft size={15} aria-hidden="true" />返回列表</button>
          <span className="detail-kind-badge"><Activity size={13} aria-hidden="true" />重要研判提醒</span>
        </div>
        <div className="detail-header-main">
          <h2 ref={heading} tabIndex={-1}>{item?.title || '重要研判提醒'}</h2>
          {handling.data && <InboxHandlingControl key={deliveryId} id={deliveryId} initial={handling.data.handling} changed={() => { handling.refresh(); changed(); }} onHandled={onHandled} />}
        </div>
        {handling.error && <p className="resource-error" role="alert">{handling.error}</p>}
      </header>
      <div className="detail-body">
        <dl className="detail-meta">
          {item?.source && <div className="detail-meta-item"><dt>研判来源</dt><dd>{item.source}</dd></div>}
          <div className="detail-meta-item"><dt>分析版本</dt><dd><code>{jobId.slice(0, 8)}</code></dd></div>
          {item?.analysisAt && <div className="detail-meta-item"><dt>分析时间</dt><dd>{informationTime(item.analysisAt)}</dd></div>}
          {item?.updatedAt && <div className="detail-meta-item"><dt>更新时间</dt><dd>{informationTime(item.updatedAt)}</dd></div>}
          {taskTitles && <div className="detail-meta-item"><dt>关联任务</dt><dd>{taskTitles}</dd></div>}
        </dl>
        <p className="resource-help">本轮提醒保留固定版本与独立办理状态。后续研判不会自动结清此提醒。</p>
        <section className="detail-section">
          <h3>固定版本研判</h3>
          <ContinuousRoundView key={jobId} jobId={jobId} visible={visible} discussion={discussion} />
        </section>
      </div>
    </div>
  </section>;
}
