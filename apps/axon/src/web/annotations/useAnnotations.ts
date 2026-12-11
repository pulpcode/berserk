import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnnotationAction, AnnotationBinding, AnnotationCurrent, AnnotationListing, AnnotationOperation, AnnotationReceipt, AnnotationRef, AnnotationVersion } from '../../contracts/annotations';
import { ApiFailure, isConnectionFailure, useApi } from '../api';
import { randomUUID } from '../random-uuid';
import { annotationPath } from './helpers';
export interface AnnotationEditStart { revision:number; baseRef:AnnotationRef|null; setId?:string }
export const annotationError = (error: unknown) => error instanceof Error ? error.message : '标注操作未完成，请重试。';

export function annotationReceiptMessage(receipt:AnnotationReceipt):string {
  const ref=receipt.afterRef ?? receipt.ref;
  const revision=ref && 'revision' in ref && Number.isSafeInteger(ref.revision) && ref.revision>0 ? ` r${ref.revision}` : '';
  switch(receipt.action){
    case 'create_draft':
    case 'apply': return `已保存到会话草稿${revision}。`;
    case 'from_source': return `已导入会话草稿${revision}。`;
    case 'publish': return `已发布${receipt.publication?.title ? `「${receipt.publication.title}」` : ''}，任务当前标注保持不变。`;
    case 'set_current': return '已设为任务当前标注。';
    case 'set_base': return '已更新会话标注基线。';
  }
}

export function useAnnotations(taskId: string, sessionId?: string, refreshKey?: string) {
  const {api}=useApi(); const alive=useRef(false); const generation=useRef(0); const lock=useRef(false);
  const [snapshot,setSnapshot]=useState<{binding?:AnnotationBinding;version?:AnnotationVersion}>({});const {binding,version}=snapshot;const [ready,setReady]=useState(false);const [refreshError,setRefreshError]=useState('');const [listing,setListing]=useState<AnnotationListing>();const [current,setCurrent]=useState<AnnotationCurrent>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [pending,setPending]=useState<{path:string;body:object & {clientActionId:string};method:'POST'|'PUT';uncertain:boolean;code?:string;detail?:string}>();
  const [offset,setOffset]=useState(0);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const refresh=useCallback(async(afterWrite=false)=>{
    const token=++generation.current;setReady(false);setRefreshError('');
    const readError=(cause:unknown)=>afterWrite ? `标注内容未能刷新：${annotationError(cause)}` : annotationError(cause);
    const results=await Promise.allSettled([api<AnnotationListing>(`/api/tasks/${encodeURIComponent(taskId)}/annotations?offset=${offset}&limit=25`),api<AnnotationCurrent>(`/api/tasks/${encodeURIComponent(taskId)}/annotations/current`),sessionId?api<AnnotationBinding>(`/api/sessions/${encodeURIComponent(sessionId)}/annotation`):Promise.resolve(undefined)]);
    if (!alive.current || token!==generation.current)return;
    const [listed,selected,bound]=results;
    if(listed.status==='fulfilled')setListing(listed.value);else setRefreshError(readError(listed.reason));
    if(selected.status==='fulfilled')setCurrent(selected.value);else {setCurrent(undefined);setRefreshError(`当前标注不可读取：${annotationError(selected.reason)}`);}
    if(bound.status==='fulfilled') {
      if(bound.value && bound.value.taskId!==taskId){setRefreshError('会话不属于当前任务，未加载或修改标注。');return;}
      const ref=bound.value?.draft?{setId:bound.value.draft.setId,revision:bound.value.draft.headRevision}:bound.value?.baseRef;
      try {
        const value=ref?await api<AnnotationVersion>(annotationPath(ref)):undefined;
        if(alive.current && token===generation.current){setSnapshot({binding:bound.value,version:value});setReady(true);}
      }catch(error){if(alive.current && token===generation.current)setRefreshError(readError(error));}
    } else setRefreshError(readError(bound.reason));
  },[api,taskId,sessionId,offset]);
  useEffect(()=>{let active=true;queueMicrotask(()=>{if(active)void refresh();});return()=>{active=false;};},[refresh,refreshKey]);
  function matchesReceipt(receipt:AnnotationReceipt|null,clientActionId:string):receipt is AnnotationReceipt {
    return !!receipt && receipt.clientActionId===clientActionId && receipt.taskId===taskId && (!receipt.sessionId || receipt.sessionId===sessionId);
  }
  async function confirmReceipt(receipt:AnnotationReceipt) {
    if(!alive.current)return;
    setPending(undefined);
    setError('');
    setNotice(annotationReceiptMessage(receipt));
    try { await refresh(true); }
    catch(error){if(alive.current)setRefreshError(`标注内容未能刷新：${annotationError(error)}`);}
  }
  async function send<T extends {clientActionId:string}>(path:string,body:T,method:'POST'|'PUT'='POST') {
    if(lock.current)return false;lock.current=true;setBusy(true);setError('');setNotice('');
    try {
      const receipt=await api<AnnotationReceipt|null>(path,body,method);
      if(!matchesReceipt(receipt,body.clientActionId)){
        if(alive.current)setPending({path,body,method,uncertain:true,detail:'未收到本次操作的回执，请查询保存回执。'});
        return false;
      }
      await confirmReceipt(receipt);
      return true;
    }
    catch(error){
      if(alive.current){
        const uncertain=isConnectionFailure(error) || error instanceof SyntaxError || error instanceof TypeError;
        if(!uncertain)setError(annotationError(error));
        setPending({path,body,method,uncertain,code:error instanceof ApiFailure?error.code:undefined});
        if(error instanceof ApiFailure && error.code==='ANNOTATION_CONFLICT')await refresh();
      }
      return false;
    }
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  async function apply(operations:AnnotationOperation[],start?:AnnotationEditStart,reconciled=false) {
    if(!sessionId || !binding?.writable || !ready || pending&&(!reconciled||pending.uncertain))return false;
    if(start?.setId && start.setId!==binding.draft?.setId)return false;
    const revision=start?.revision ?? binding.draft?.headRevision ?? 0;
    const body:AnnotationAction=revision?{action:'apply',clientActionId:randomUUID(),expectedRevision:revision,operations}:{action:'create_draft',clientActionId:randomUUID(),baseRef:start?start.baseRef:binding.baseRef,operations};
    return send(`/api/sessions/${encodeURIComponent(sessionId)}/annotation/actions`,body);
  }
  async function queryReceipt(){
    if(!pending || lock.current)return;setBusy(true);setError('');lock.current=true;
    try{
      const receipt=await api<AnnotationReceipt|null>(`/api/annotation-actions/${encodeURIComponent(pending.body.clientActionId)}`);
      if(!matchesReceipt(receipt,pending.body.clientActionId)){
        if(alive.current)setPending({...pending,detail:'尚未查询到回执；未自动重试，编辑内容仍保留。'});
        return null;
      }
      await confirmReceipt(receipt);
      return receipt;
    }
    catch(error){if(alive.current)setError(annotationError(error));}finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  const clearNotice=useCallback(()=>setNotice(''),[]);
  return {api,binding,version,listing,current,ready,busy,notice,clearNotice,error:error||refreshError,setError,pending,offset,setOffset,refresh,apply,send,queryReceipt,
    discardPending:()=>{setPending(undefined);setError('');},
    setBase:(ref:AnnotationRef|null)=>sessionId && binding?send(`/api/sessions/${encodeURIComponent(sessionId)}/annotation/base`,{clientActionId:randomUUID(),expectedBindingRevision:binding.bindingRevision,baseRef:ref},'PUT'):Promise.resolve(false),
  };
}
