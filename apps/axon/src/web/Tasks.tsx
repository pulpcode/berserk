import { TaskExpertDefault } from './ExpertDefaults';
import { randomUUID } from './random-uuid';
import { useEffect, useRef, useState } from 'react';
import type { Identity, TaskSpace } from '../contracts/access';
import type { NewTaskSuggestion, TaskLinksView, TaskSuggestionCreateResult } from '../contracts/task-information';
import { isConnectionFailure, useApi } from './api';
import { Panel } from './Resources';
import { contextDraft, TaskContextEditor, TaskContextSummary, validateContext } from './TaskContextEditor';

export type TaskCreationSource = { eventId: string; jobId: string; suggestion?: NewTaskSuggestion };
export function TaskPanel({identity,task,visibility,source,showInformation,close,saved,personalOnly=false,startConversation=false}:{identity:Identity;personalOnly?:boolean;startConversation?:boolean;task?:TaskSpace;visibility:'public'|'private';source?:TaskCreationSource;showInformation?:(taskId:string)=>void;close:()=>void;saved:(task:TaskSpace)=>void}) {
  const {api}=useApi();
  const suggestion=source?.suggestion;
  const [base,setBase]=useState(task); const [title,setTitle]=useState(task?.title || suggestion?.title || ''); const [goal,setGoal]=useState(task?.goal || suggestion?.goal || '');
  const [reason,setReason]=useState(suggestion?.reason || ''); const alive=useRef(true); const titleInput=useRef<HTMLInputElement>(null);
  useEffect(()=>()=>{alive.current=false;},[]);
  const [context,setContext]=useState(()=>contextDraft(task?.context)); const [contextDirty,setContextDirty]=useState(false); const [contextErrors,setContextErrors]=useState<Record<string,string>>({});
  const [needsQuery,setNeedsQuery]=useState(false);
  const [error,setError]=useState(''); const [busy,setBusy]=useState(false); const pending=useRef(false);
  const [latest,setLatest]=useState<TaskSpace>(); const [actionId]=useState(()=>randomUUID());
  const isPublic=(base?.visibility || visibility)==='public';
  const canManage=!base?.readOnly && (isPublic ? identity.createPublicTask : !base || base.ownerSeatId===identity.seatId);
  const kind=isPublic?'任务':'空间';
  useEffect(() => {
    if (!canManage) return;
    const frame = requestAnimationFrame(() => titleInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [canManage]);
  async function run(action?:'archive'|'reopen') {
    if(!canManage || pending.current || needsQuery)return;
    const validated=validateContext(context);
    if(!action && contextDirty && Object.keys(validated.errors).length){setContextErrors(validated.errors);return;}
    const update={title,goal,...(contextDirty && (base || validated.context)?{context:validated.context}:{})};
    pending.current=true;setBusy(true);setError('');
    try {
      const result=source ? (await api<TaskSuggestionCreateResult>(`/api/information/events/${encodeURIComponent(source.eventId)}/tasks`,{...update,jobId:source.jobId,clientActionId:actionId,reason})).task : base ? action ? await api<TaskSpace>(`/api/tasks/${base.id}/${action}`,{revision:base.revision}) : await api<TaskSpace>(`/api/tasks/${base.id}`,{...update,revision:base.revision},'PUT') : await api<TaskSpace>('/api/tasks',{...update,visibility,clientActionId:actionId});
      if(alive.current){saved(result);close();}
    } catch(reason){if(!alive.current)return;setNeedsQuery(true);setLatest(undefined);setError(reason instanceof Error?reason.message:'操作未完成，请核对最新记录。');} finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  async function queryCreation() {
    try {
      let created:TaskSpace|undefined;
      if(source){const value=await api<TaskLinksView>(`/api/information/events/${encodeURIComponent(source.eventId)}/task-links?jobId=${encodeURIComponent(source.jobId)}`);if(value.creation)created=await api<TaskSpace>(`/api/tasks/${encodeURIComponent(value.creation.taskSpaceId)}`);}
      else created=(await api<TaskSpace[]>(`/api/tasks?clientActionId=${actionId}`))[0];
      if(!alive.current)return;
      if(created){saved(created);close();}else{setNeedsQuery(false);setError(`已核对：尚未创建${kind}，可继续编辑并重试。`);}
    }catch(reason){if(alive.current)setError(reason instanceof Error?reason.message:'查询未完成，请重试。');}
  }
  const panelTitle = source ? '创建公共任务并关联' : base ? `${kind}说明` : isPublic ? '新建任务空间' : '新建个人空间';
  const panelSubtitle = `${isPublic ? '所有席位可使用任务空间；任务说明由获授权席位统一管理，文件与对话各自独立。' : personalOnly ? startConversation ? '先创建个人空间，再开始对话。资料与对话仅当前账号可见。' : '仅当前账号可查看和管理，用于自己的资料、指令与对话。' : '仅本席位可查看和管理，用于自己的资料、指令与对话。'}${base?.readOnly ? ` 此${kind}只读，历史仍可查看。` : base?.state === 'archived' ? ` 此${kind}已归档，历史仍可查看。` : ''}`;
  const isCompact = personalOnly && !source;
  const submitLabel = busy ? '保存中…' : source ? '创建公共任务并关联' : base ? '保存说明' : isPublic ? '创建任务空间' : startConversation ? '创建并开始对话' : '创建个人空间';
  const submitDisabled = busy || needsQuery || !title.trim() || Boolean(source && (!goal.trim() || !reason.trim()));
  return <Panel
    title={panelTitle}
    subtitle={panelSubtitle}
    className={`task-space-panel${isCompact ? ' is-compact' : ''}`}
    autoFocusClose={!canManage}
    close={close}
  >
    <form className="workspace-form task-space-form" onSubmit={e=>{e.preventDefault();void run();}}>
      {base && !personalOnly && (
        <div className="task-space-meta">
          <div className="task-space-meta-info">
            <span className={`task-space-badge${base.state === 'archived' ? ' is-archived' : ''}`}>{base.state === 'active' ? '进行中' : '已归档'}</span>
            <span>{isPublic ? '创建席位' : '所属席位'}：{base.ownerSeatId}</span>
          </div>
          {showInformation && <button type="button" className="task-space-link-action" onClick={()=>{close();showInformation(base.id);}}>相关信息</button>}
        </div>
      )}
      <div className="task-form-field">
        <div className="task-field-header">
          <span className="task-field-label-group">
            <label htmlFor="task-title">{kind}名称</label>
            {canManage && <span className="task-field-required" aria-hidden="true">*</span>}
          </span>
          {canManage && <span className="task-field-meta" aria-hidden="true">{title.length} / 60</span>}
        </div>
        <input
          ref={titleInput}
          id="task-title"
          value={title}
          disabled={!canManage || busy}
          placeholder={isPublic ? '例如：汛期应急保障联合调度' : '例如：周报整理、技术资料库'}
          onChange={e=>setTitle(e.target.value)}
          maxLength={60}
          required
        />
      </div>
      <div className="task-form-field">
        <div className="task-field-header">
          <span className="task-field-label-group">
            <label htmlFor="task-goal">目标与说明</label>
            {canManage && isPublic && <span className="task-field-required" aria-hidden="true">*</span>}
          </span>
          {canManage && !isPublic && <span className="task-field-badge" aria-hidden="true">选填</span>}
        </div>
        <textarea
          id="task-goal"
          value={goal}
          disabled={!canManage || busy}
          placeholder={isPublic ? '说明任务目标、范围与关键要求，便于各席位快速对齐背景' : '补充空间用途、背景或常用约定，便于后续对话更快进入状态'}
          onChange={e=>setGoal(e.target.value)}
          maxLength={8000}
          rows={isCompact ? 4 : 5}
          required={isPublic}
        />
      </div>
      {source && (
        <div className="task-form-field">
          <div className="task-field-header">
            <span className="task-field-label-group">
              <label htmlFor="task-association-reason">关联理由</label>
              <span className="task-field-required" aria-hidden="true">*</span>
            </span>
          </div>
          <textarea
            id="task-association-reason"
            value={reason}
            disabled={busy}
            placeholder="说明基于当前信息创建该公共任务并关联的原因"
            onChange={event=>setReason(event.target.value)}
            maxLength={1500}
            rows={3}
            required
          />
          <p className="task-form-notice">请确认名称与目标适合公开。原信息、分析正文与附件保留原有访问权限；已启用的持续分析配置会按获准资料范围核对新任务。</p>
        </div>
      )}
      {!personalOnly && <TaskContextEditor draft={context} change={value=>{setContext(value);setContextDirty(true);setContextErrors({});}} disabled={!canManage || busy} errors={contextErrors}/>}
      {(error || (needsQuery && !base)) && (
        <div className="task-form-alert">
          {error && <p className="resource-error" role="alert">{error}</p>}
          {((needsQuery && !base) || (error && base)) && (
            <div className="task-form-alert-actions">
              {needsQuery && !base && <button type="button" disabled={busy} onClick={()=>void queryCreation()}>核对创建结果</button>}
              {error && base && <button type="button" disabled={busy} onClick={()=>{void api<TaskSpace>(`/api/tasks/${base.id}`).then(setLatest).catch(reason=>setError(String(reason.message)));}}>查看最新说明</button>}
            </div>
          )}
        </div>
      )}
      {latest && (
        <aside className="task-comparison">
          <strong>最新说明（你的编辑仍保留）</strong>
          <p>{latest.title}</p>
          <p>{latest.goal}</p>
          {!personalOnly && <TaskContextSummary context={latest.context}/>}
          <button type="button" onClick={()=>{setBase(latest);if(!contextDirty)setContext(contextDraft(latest.context));setLatest(undefined);setNeedsQuery(false);setError('已采用最新版本号，请合并需要的内容后再保存。');}}>已核对，继续合并编辑</button>
        </aside>
      )}
      {canManage && (
        <div className="dialog-actions task-dialog-actions">
          {base && (
            <button
              type="button"
              className={base.state === 'active' ? 'task-archive-action' : 'task-reopen-action'}
              disabled={busy}
              onClick={()=>{if(base.state==='archived' || window.confirm('归档后保留历史，并停止新的处理；可以重新开启。'))void run(base.state==='active'?'archive':'reopen');}}
            >
              {base.state==='active'?`归档${kind}`:'重新开启'}
            </button>
          )}
          <div className="task-dialog-primary-group">
            <button type="button" className="task-cancel-action" disabled={busy} onClick={close}>取消</button>
            <button className="primary-action" type="submit" disabled={submitDisabled}>{submitLabel}</button>
          </div>
        </div>
      )}
    </form>
    {!personalOnly && base && canManage && base.state === 'active' && (
      <div className="task-expert-default-section">
        <TaskExpertDefault taskId={base.id} />
      </div>
    )}
  </Panel>;
}

export function useTasks(enabled:boolean, focusedTaskId?:string) {
  const {api}=useApi(); const [tasks,setTasks]=useState<TaskSpace[]>([]); const [error,setError]=useState(''); const [revision,setRevision]=useState(0); const [connectionError,setConnectionError]=useState(false);
  useEffect(()=>{
    if(!enabled)return; let current=true; let pending=false;
    const load=async()=>{if(pending)return;pending=true;try{const result=await api<TaskSpace[]>('/api/tasks');if(focusedTaskId&&!result.some(task=>task.id===focusedTaskId)){try{result.push(await api<TaskSpace>(`/api/tasks/${encodeURIComponent(focusedTaskId)}`));}catch{/* A removed or unauthorized task does not invalidate the directory. */}}if(current){setTasks(result);setError('');setConnectionError(false);}}catch(reason){if(current){setError(reason instanceof Error?reason.message:'任务目录读取失败。');setConnectionError(isConnectionFailure(reason));}}finally{pending=false;}};
    void load();const timer=setInterval(()=>void load(),5000); return()=>{current=false;clearInterval(timer);};
  },[api,enabled,revision,focusedTaskId]);
  return {tasks,error,connectionError,refresh:()=>setRevision(x=>x+1),saved:(task:TaskSpace)=>{setTasks(old=>[task,...old.filter(item=>item.id!==task.id)]);setRevision(x=>x+1);}};
}
