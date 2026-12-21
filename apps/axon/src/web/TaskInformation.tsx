import { LoadingIndicator } from './LoadingIndicator';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, FileText, RefreshCw } from 'lucide-react';
import type { Identity, TaskSpace } from '../contracts/access';
import type { BackgroundAction } from '../contracts/background';
import type { TaskInformationDetail, TaskInformationPage } from '../contracts/task-information';
import type { Workspace } from '../contracts/index';
import { useSituationMap } from './situation/MapContext';
const AnnotationWorkspace=lazy(()=>import('./annotations/AnnotationWorkspace'));
const SituationView=lazy(()=>import('./situation/SituationView'));
import { useApi } from './api';
import { ContextEvidence } from './ContextEvidence';
import { InformationContinuation } from './InformationContinuation';
import { TaskAssociations } from './TaskAssociations';
import { AnalysisHistory, InformationFiles, InformationPagination, InformationText, informationTime, useInformationQuery } from './information-ui';

function readTab(mapEnabled: boolean) {
  const params = new URLSearchParams(location.search);
  const tab = params.get('tab');
  return (tab === 'situation' && mapEnabled || tab === 'information' || tab === 'description') ? tab! : params.has('eventId') || params.has('jobId') ? 'information' : 'description';
}
function readSelection() { const params = new URLSearchParams(location.search); return { eventId: params.get('eventId') || '', jobId: params.get('jobId') || '' }; }
export function TaskInformation({ informationEnabled, taskId, visible, identity, tasks, workspaces, seats, prepared, openSession, savedTask, openTask, home, headerAction }: { informationEnabled: boolean; headerAction?: ReactNode; home: (visible: boolean, openInformation: (eventId: string, jobId: string) => void) => ReactNode; taskId: string; visible: boolean; identity: Identity; tasks: TaskSpace[]; workspaces: Workspace[]; seats: Array<{id:string;name:string}>; prepared: (action: BackgroundAction, current: () => boolean, sendNow?: boolean) => Promise<boolean>; openSession: (id: string) => void; savedTask: (task: TaskSpace) => void; openTask: (id: string) => void }) {
  const { domId } = useApi(); const map=useSituationMap(); const readOnly=identity.canCollaborate===false;
  const [selection, setSelection] = useState(readSelection); const [search, setSearch] = useState(''); const [sourceId, setSourceId] = useState(''); const [offset, setOffset] = useState(0);
  const [requestedTab, setTab] = useState(() => readTab(map.enabled));
  const tab = requestedTab === 'information' && !informationEnabled ? 'description' : requestedTab;
  function changeTab(next: string) {
    if (next === requestedTab) return;
    const query = new URLSearchParams(location.search);
    query.set('tab', next);
    history.pushState(null, '', `${location.pathname}?${query}`);
    setTab(next);
  }
  const base = `/api/tasks/${encodeURIComponent(taskId)}/information`;
  const query = new URLSearchParams({ offset: String(offset), limit: '25', ...(search ? { query: search } : {}), ...(sourceId ? { sourceId } : {}) });
  const list = useInformationQuery<TaskInformationPage>(`${base}?${query}`, visible && tab === 'information');
  const detailBase = selection.eventId ? `${base}/${encodeURIComponent(selection.eventId)}` : '';
  const detail = useInformationQuery<TaskInformationDetail>(detailBase && selection.jobId ? `${detailBase}?jobId=${encodeURIComponent(selection.jobId)}` : undefined, visible && tab === 'information');
  const task = tasks.find(item => item.id === taskId); const value = detail.error ? undefined : detail.data;
  function select(eventId: string, jobId = '') {
    setSelection({ eventId, jobId });
    history.pushState(null, '', `/tasks/${encodeURIComponent(taskId)}/information${eventId ? `?${new URLSearchParams({ tab: 'information', eventId, jobId })}` : '?tab=information'}`);
  }
  useEffect(() => {
    const pop = () => { if (location.pathname === `/tasks/${encodeURIComponent(taskId)}/information`) { setSelection(readSelection()); setTab(readTab(map.enabled)); } };
    window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop);
  }, [taskId,map.enabled]);
  const sourceChoices = new Map(list.data?.sources?.map(source => [source.id, source.name]) ?? list.data?.items.map(item => [item.sourceId, item.sourceName || item.sourceId]));
  if (sourceId && !sourceChoices.has(sourceId)) sourceChoices.set(sourceId, sourceId);
  return <section id={domId('task-information')} className="information-inbox task-information" hidden={!visible} tabIndex={-1} aria-label="任务详情">
    <header className="information-heading"><div><h1>{task?.title || '任务'}</h1><p className="task-home-meta">{task?.visibility === 'private' ? '个人空间' : '任务空间'}<span className={task?.readOnly || task?.state === 'archived' ? 'is-muted' : 'is-active'}>{task?.readOnly ? '只读' : task?.state === 'archived' ? '已归档' : '进行中'}</span></p></div>{(headerAction || tab === 'information') && <div className="task-heading-actions">{headerAction}{tab === 'information' && <button onClick={() => { list.refresh(); detail.refresh(); }}><RefreshCw size={16} aria-hidden="true" />刷新相关信息</button>}</div>}</header>
    <nav className="task-page-tabs" aria-label="任务详情页签">{([['description',task?.visibility === 'private' ? '空间说明' : '任务说明'],['information','相关信息'],['situation','态势']] as const).filter(([id]) => (id !== 'situation' || map.enabled) && (id !== 'information' || informationEnabled)).map(([id,label]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={()=>changeTab(id)}>{label}</button>)}</nav>
    {visible && map.enabled && tab === 'situation' && <Suspense fallback={<LoadingIndicator label="正在加载态势…" />}><>{readOnly?<SituationView taskId={taskId} readOnly taskMode taskContext={task?.context} reference={()=>{}}/>:<AnnotationWorkspace key={taskId} taskId={taskId} taskTitle={task?.title} openTask={()=>changeTab('description')} taskContext={task?.context} archived={Boolean(task?.readOnly||task?.state==='archived')} reference={map.annotationReference} sourceReference={map.reference} openSession={openSession} derive={map.derive}/>}</></Suspense>}
    <div hidden={tab !== 'description'}>{home(visible && tab === 'description', (eventId, jobId) => { select(eventId, jobId); setTab('information'); })}</div>
    <div hidden={tab !== 'information'}>
    <div className="information-toolbar"><label>搜索信息<input type="search" placeholder="标题或关联理由" value={search} onChange={event => { setSearch(event.target.value); setOffset(0); }} /></label><label>来源<select value={sourceId} onChange={event => { setSourceId(event.target.value); setOffset(0); }}><option value="">全部来源</option>{[...sourceChoices].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label></div>
    {list.error && <p className="resource-error" role="alert">{list.error}<button onClick={list.refresh}>重新读取列表</button></p>}
    <div className="information-split"><div className="information-list"><ul>{list.data?.items.map(item => <li key={item.eventId}><button aria-current={selection.eventId === item.eventId ? 'true' : undefined} onClick={() => select(item.eventId, item.jobId)}><strong>{item.title}</strong><span>{item.sourceName || item.sourceId} · {item.mode === 'include' ? '人工保留' : '自动关联'}</span><span>{item.reason}</span><small>接收：{informationTime(item.receivedAt)}</small>{item.occurredAt && <small>业务时间：{informationTime(item.occurredAt)}</small>}<small>分析：{informationTime(item.analysisAt)}</small>{item.taskChanged && <small>任务说明已更新，关联依据为旧版本</small>}</button></li>)}</ul>{!list.data && !list.error && <LoadingIndicator label="正在读取相关信息…" />}{list.data && !list.data.items.length && <p className="information-empty"><FileText size={24} aria-hidden="true" />当前没有符合条件的获准关联信息。</p>}<InformationPagination page={list.data} change={setOffset} /></div>
      <div className="information-detail">{!selection.eventId ? <p className="information-empty">选择一条信息查看内容、分析和关联依据。</p> : <>
        <button className="information-back" onClick={() => select('')}><ArrowLeft size={15} aria-hidden="true" />返回列表</button>
        {detail.error && <p className="resource-error" role="alert">{detail.error} 当前详情不能继续处理。<button onClick={() => { detail.refresh(); list.refresh(); }}>重新读取</button></p>}
        {!value ? !detail.error && <LoadingIndicator label="正在读取信息…" /> : <>
          <header><h2>{value.title}</h2><p>{value.sourceName || value.sourceId} · 分析于 {informationTime(value.analysisAt)}</p><p>{value.reason}</p>{value.taskChanged && <p className="resource-help">任务说明已更新，关联依据为旧版本。</p>}</header>
          <section><h3>处理结果</h3><InformationText evidence={value.queryMessages}>{value.resultText || '此次处理没有文字答复。'}</InformationText><InformationFiles files={value.resultFiles} base={`${detailBase}/files`} query={new URLSearchParams({ jobId: value.jobId }).toString()} /><ContextEvidence messages={value.queryMessages} /></section>
          <details className="information-original"><summary>查看信息与附件</summary><InformationText>{value.text}</InformationText><InformationFiles files={value.event.files} base={`${detailBase}/files`} query={new URLSearchParams({ jobId: value.jobId }).toString()} /></details>
          {!readOnly&&<TaskAssociations key={`links:${value.eventId}:${value.jobId}`} eventId={value.eventId} jobId={value.jobId} visible={visible && tab === 'information'} identity={identity} tasks={tasks} savedTask={savedTask} openTask={openTask} changed={() => { list.refresh(); detail.refresh(); }} />}
          {!readOnly&&<InformationContinuation key={`${taskId}:${value.eventId}:${value.jobId}`} scope={`task:${taskId}:${value.eventId}:${value.jobId}`} visible={visible && tab === 'information'} base={detailBase} jobId={value.jobId} fixedTaskId={taskId} tasks={tasks} workspaces={workspaces} files={value.event.files} resultFiles={value.resultFiles} prepared={prepared} openSession={openSession} changed={() => { list.refresh(); detail.refresh(); }} />}
          {value.analyses && <AnalysisHistory items={value.analyses} seats={seats} openSession={readOnly?undefined:openSession} />}
        </>}
      </>}</div>
    </div>
    </div>
  </section>;
}
