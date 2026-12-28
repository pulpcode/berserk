import { MapHost } from './popout';
import { MapTransferContext } from './map-transfer';
import type { Action, MapSelection as MapTargets, Snapshot } from './popout-protocol';
import { LoadingIndicator } from '../LoadingIndicator';
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useSyncExternalStore, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Map as MapIcon, MapPin, ExternalLink, Maximize2, Minimize2, X } from 'lucide-react';
import type { SituationObject } from '../../contracts/context';
import type { AnnotationSelection, AnnotationRef } from '../../contracts/annotations';
import type { TaskContext } from '../../contracts/access';
import { annotationKey, annotationLabel } from '../annotations/helpers';
import type { SpatialResult } from '../../contracts/spatial';
import type { AnalysisMapState } from './analysis-runtime';
import { analysisLabels, analysisValue } from './AnalysisPanel';
import type { PublicMessage } from '../../contracts';
import { annotationMapEntries, spatialMapEntries, messageReferences, verifiedReference, type MapReference } from './evidence';
const AnnotationWorkspace=lazy(()=>import('../annotations/AnnotationWorkspace'));
const SituationView=lazy(()=>import('./SituationView'));
type WorkspaceLayout = 'conversation' | 'split' | 'map';
type MapSelection = MapTargets & { restored?: Snapshot; navigationKey: string; layout: WorkspaceLayout };
function splitMetrics(width: number, chatFraction: number) {
  const available = Math.max(1, width - 8);
  const narrow = width > 0 && width < 748;
  const minimum = Math.min(.5, 320 / available);
  const maximum = Math.max(minimum, 1 - 420 / available);
  const fraction = Math.min(maximum, Math.max(minimum, chatFraction));
  return { available, narrow, minimum, maximum, fraction };
}
const MapContext=createContext<{
  enabled: boolean; dock?: () => void; opening?: boolean;
  openAnalysis:(result:SpatialResult)=>void;
  open:(reference?:MapReference)=>void; reference:(item:SituationObject)=>void;
  openAnnotations:(ref?:AnnotationSelection)=>void; annotationReference:(ref:AnnotationSelection)=>void;
  derive:(taskId:string,ref:AnnotationRef)=>Promise<void>; openSession:(id:string)=>void;
  layout:WorkspaceLayout; dirty:boolean; chooseLayout:(layout:WorkspaceLayout, restoreFocus?:boolean)=>void; panel?:ReactNode;
}>({enabled:false,openAnalysis:()=>{},open:()=>{},reference:()=>{},openAnnotations:()=>{},annotationReference:()=>{},derive:async()=>{},openSession:()=>{},layout:'conversation',dirty:false,chooseLayout:()=>{}});
export const useSituationMap=()=>useContext(MapContext);
export interface SituationMapHandle { close: () => void; restoreChat: (narrow: boolean) => void }
export function SituationProvider({children,reference,navigationKey,annotations,readOnly=false,
  control, onOpen, active, identityKey, seatId, inChat, sessionId, workspaceId, draftKey, busy, loading, returnToChat,
  openTask, openSession, derive,
}:{
  control?:Ref<SituationMapHandle>; onOpen?:()=>void;
  active?:boolean; identityKey?:string; seatId?:string; inChat?:boolean; sessionId?:string;
  workspaceId?:string; draftKey?:string; busy?:boolean; loading?:boolean; returnToChat?:()=>void;
  openTask?:(taskId:string)=>void; openSession?:(id:string)=>void; derive?:(taskId:string,ref:AnnotationRef)=>Promise<void>;
  readOnly?:boolean;children:ReactNode;reference:(item:SituationObject)=>void|string;navigationKey:string;annotations?:{taskId:string;taskTitle?:string;openTask?:()=>void;sessionId?:string;taskContext?:TaskContext;archived?:boolean;refreshKey?:string;reference:(ref:AnnotationSelection)=>void|string;derive:(taskId:string,ref:AnnotationRef)=>Promise<void>;openSession:(id:string)=>void}}) {
  const [selection,setSelection]=useState<MapSelection>();
  const [dirtyState,setDirtyState]=useState<{ key: string; value: boolean }>({ key: '', value: false });
  const trigger=useRef<HTMLElement|null>(null);
  const current=selection?.navigationKey===navigationKey?selection:undefined;
  const [host] = useState(() => new MapHost());
  const { phase, notice } = useSyncExternalStore(host.subscribe, host.read, host.read);
  const detached = phase === 'external' || phase === 'reconnecting';
  const pendingRestore = useRef<{ owner: string; snapshot: Snapshot } | undefined>(undefined);
  const owner = JSON.stringify([workspaceId, sessionId || draftKey]);
  const resume = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ owner, inChat, reference, annotations, busy, loading, openTask, openSession, derive });
  useLayoutEffect(() => {
    latest.current = { owner, inChat, reference, annotations, busy, loading, openTask, openSession, derive };
    if (inChat && !loading) resume.current?.();
    const task = annotations && {
      taskId: annotations.taskId, taskTitle: annotations.taskTitle, sessionId: annotations.sessionId,
      taskContext: annotations.taskContext, archived: annotations.archived, refreshKey: annotations.refreshKey,
    };
    async function action(request: Action) {
      const currentTarget = latest.current;
      if (request.kind === 'session') { (currentTarget.openSession ?? currentTarget.annotations?.openSession)?.(request.id); return; }
      if (request.kind === 'task') {
        if (request.taskId && currentTarget.openTask) currentTarget.openTask(request.taskId);
        else currentTarget.annotations?.openTask?.();
        return;
      }
      if (request.kind === 'derive') return (currentTarget.derive ?? currentTarget.annotations?.derive)?.(request.taskId, request.ref);
      if (!inChat) {
        if (resume.current) throw new Error('正在返回对话，请稍候。');
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            resume.current = undefined;
            reject(new Error('返回原对话超时，请重试。'));
          }, 10000);
          resume.current = () => {
            window.clearTimeout(timer);
            resume.current = undefined;
            resolve();
          };
          try { returnToChat?.(); }
          catch (error) {
            window.clearTimeout(timer);
            resume.current = undefined;
            reject(error);
          }
        });
      }
      const target = latest.current;
      if (target.owner !== owner || !target.inChat || target.loading || readOnly) throw new Error('请返回原对话后重试。');
      if (target.busy) throw new Error('正在执行时只能排队文本，请等待回复完成后引用地图对象。');
      const error = request.kind === 'source' ? target.reference(request.item)
        : request.kind === 'annotation' ? target.annotations?.reference(request.selection) : undefined;
      if (typeof error === 'string') throw new Error(error);
    }
    function restore(snapshot: Snapshot) {
      if (!inChat) { pendingRestore.current = { owner, snapshot }; return; }
      onOpen?.();
      host.replaceSnapshot(snapshot);
      setSelection({ navigationKey, layout: 'split', restored: snapshot, analysis: snapshot.analysis });
    }
    host.configure({ identityKey, seatId, inChat, loading, binding: { workspaceId, sessionId, draftKey, task, readOnly }, action, restore });
    if (inChat && pendingRestore.current) {
      if (pendingRestore.current.owner === owner) restore(pendingRestore.current.snapshot);
      pendingRestore.current = undefined;
    }
  });
  useLayoutEffect(() => {
    if (active) return host.attach();
  }, [host, active, identityKey]);
  useLayoutEffect(() => {
    if (!current && phase === 'inline') {
      host.replaceSnapshot({});
      host.edit(false, false);
    } else if (current && !detached) host.update({ analysis: current.analysis });
  }, [host, current, detached, phase]);
  const layout=detached ? 'conversation' : current?.layout || 'conversation';
  const dirty=Boolean(current && dirtyState.key===navigationKey && dirtyState.value);
  const handleDirtyChange=useCallback((value:boolean)=>setDirtyState({ key: navigationKey, value }),[navigationKey]);
  function chooseLayout(next:WorkspaceLayout, restoreFocus=true){if(layout==='conversation' && next!=='conversation'){trigger.current=document.activeElement as HTMLElement;onOpen?.();}else if(next!=='conversation'){onOpen?.();}setSelection(previous=>next==='conversation' && previous?.navigationKey!==navigationKey?previous:{...((previous?.navigationKey===navigationKey)?previous:{}),navigationKey,layout:next});if(next==='conversation' && restoreFocus)requestAnimationFrame(()=>{const target=trigger.current?.isConnected && trigger.current.getClientRects().length?trigger.current:Array.from(document.querySelectorAll<HTMLElement>('.open-situation-map')).find(button=>button.getClientRects().length);target?.focus();});}
  useImperativeHandle(control,()=>({
    close:()=>{if(layout!=='conversation')chooseLayout('conversation',false);},
    restoreChat: narrow => chooseLayout(narrow ? 'conversation' : 'split', false),
  }));
  function reveal(change:Partial<MapSelection>){
    if (host.focus(change)) return;
    trigger.current=document.activeElement as HTMLElement;
    onOpen?.();
    setSelection(previous=>{
      const base=previous?.navigationKey===navigationKey?previous:undefined;
      return {...base,navigationKey,layout:'split',...change,
        sourceFocusRequest:(base?.sourceFocusRequest || 0)+('source' in change?1:0),
        annotationFocusRequest:(base?.annotationFocusRequest || 0)+('annotation' in change?1:0)};
    });
  }
  function afterReference(){
    const workspace=Array.from(document.querySelectorAll<HTMLElement>('.conversation-map-workspace:not([hidden])')).find(workspace=>workspace.getClientRects().length);
    chooseLayout(workspace && workspace.clientWidth<748?'conversation':'split');
    requestAnimationFrame(()=>workspace?.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')?.focus());
  }
  const sourceReference=(item:SituationObject)=>{reference(item);afterReference();};
  const annotationReference=(ref:AnnotationSelection)=>{annotations?.reference(ref);afterReference();};
  const workspaceControls=<div className="map-workspace-controls" role="group" aria-label="地图窗口控制">
    <button type="button" className="icon-button" data-map-layout-control aria-label="独立窗口打开" title="独立窗口打开" onClick={host.open}><ExternalLink size={18} aria-hidden="true"/></button>
    <button type="button" className="icon-button" aria-label={layout==='map'?'还原地图':'放大地图'} title={layout==='map'?'还原地图':'放大地图'} data-map-layout-control onClick={()=>chooseLayout(layout==='map'?'split':'map')}>{layout==='map'?<Minimize2 size={18} aria-hidden="true"/>:<Maximize2 size={18} aria-hidden="true"/>}</button>
    <button type="button" className="icon-button" aria-label="关闭态势地图" title="关闭态势地图" data-map-layout-control onClick={()=>chooseLayout('conversation')}><X size={18} aria-hidden="true"/></button>
  </div>;
  const changeAnalysis=(change:(state:NonNullable<MapSelection['analysis']>)=>MapSelection['analysis'])=>setSelection(previous=>previous?.navigationKey===navigationKey && previous.analysis?{...previous,analysis:change(previous.analysis)}:previous);
  const analysis:AnalysisMapState|undefined=current?.analysis?{...current.analysis,
    toggle:()=>changeAnalysis(state=>({...state,visible:!state.visible})),
    clear:()=>changeAnalysis(()=>undefined),
    pick:selected=>changeAnalysis(state=>({...state,selected})),
    locate:focusItem=>changeAnalysis(state=>({...state,visible:true,selected:focusItem,focusItem,focusRequest:state.focusRequest+1})),
  }:undefined;
  const openAnalysis=(result:SpatialResult)=>reveal({analysis:{result,visible:true,focusRequest:(current?.analysis?.focusRequest || 0)+1}});
  const panel=current && !detached ?<MapTransferContext.Provider value={{ initial: current.restored, update: host.update, edit: host.edit }}>
    {notice && <div role="status">{notice}</div>}
    {phase === 'opening' && <div role="status">正在打开独立地图窗口…</div>}
    <Suspense fallback={<LoadingIndicator label="正在打开地图…" />}>{annotations
    ? <AnnotationWorkspace key={`${navigationKey}:${annotations.taskId}:${annotations.sessionId || ''}`} {...annotations} analysis={analysis} workspaceControls={workspaceControls} initial={current.annotation} focusRequest={current.annotationFocusRequest} sourceInitial={current.source} sourceFocusRequest={current.sourceFocusRequest} reference={annotationReference} sourceReference={sourceReference} onDirtyChange={handleDirtyChange}/>
    : <SituationView readOnly={readOnly} key={navigationKey} analysis={analysis} workspaceControls={workspaceControls} initial={current.source} focusRequest={current.sourceFocusRequest} reference={sourceReference}/>}</Suspense></MapTransferContext.Provider>:undefined;
  return <MapContext.Provider value={{enabled:true,opening:phase==='opening',dock:detached ? () => host.dock() : undefined,openAnalysis,open:item=>reveal({source:item}),reference:sourceReference,openAnnotations:item=>reveal({annotation:item}),annotationReference,derive:annotations?.derive || (async()=>{}),openSession:annotations?.openSession || (()=>{}),layout,dirty,chooseLayout,panel}}>
    {detached && notice && <div className="map-reconnect" role="status">{notice}</div>}
    {phase === 'reconnecting' && <div className="map-reconnect" role="status">正在重新连接地图…
      <button onClick={host.retry}>重试连接</button>
      <button onClick={host.recover}>在主屏恢复最近视图</button></div>}
    {children}</MapContext.Provider>;
}

export function OpenSituationMap({ disabled = false }: { disabled?: boolean }) {
  const { layout, dirty, chooseLayout, dock, opening } = useSituationMap();
  const expanded = layout !== 'conversation';
  const label = dock ? '收回态势地图（已在独立窗口打开）' : expanded ? '收起态势地图' : '打开态势地图';
  const warn = !dock && !expanded && dirty;
  return <button type="button" className="icon-button workspace-tool open-situation-map"
    aria-label={label} title={warn ? '打开态势地图（有未保存标绘）' : label}
    data-detached={!!dock} aria-expanded={expanded} data-map-layout-control disabled={disabled || opening}
    onClick={dock ?? (() => chooseLayout(expanded ? 'conversation' : 'split', false))}>
    <MapIcon size={20} strokeWidth={1.75} aria-hidden="true"/>
    {warn && <span className="workspace-tool-dot is-warning" aria-hidden="true"/>}
  </button>;
}

// Layout changes hide the existing panes; only business navigation replaces their scope.
export interface ExtraRightBrowserPanel {
  open: boolean;
  activeTab: 'map' | 'browser';
  onSelectTab: (tab: 'map' | 'browser') => void;
  browserNode: ReactNode;
  browserLabel?: string;
  detached: boolean;
}
type WorkspaceProps = { children: ReactNode; active?: boolean; onChatHidden?: (mode: 'narrow' | 'maximized' | null) => void; extraRightPanel?: ExtraRightBrowserPanel };
export function SituationWorkspace({ children, active = true, onChatHidden, extraRightPanel }: WorkspaceProps) {
  const map = useSituationMap();
  if (!map.enabled && !extraRightPanel) return <div hidden={!active} className="conversation-map-workspace layout-conversation"><div className="conversation-pane">{children}</div></div>;
  return <MapWorkspace active={active} onChatHidden={onChatHidden} extraRightPanel={extraRightPanel}>{children}</MapWorkspace>;
}
function MapWorkspace({ children, active, onChatHidden, extraRightPanel }: WorkspaceProps) {
  const { layout: mapLayout, panel, opening } = useSituationMap();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [chatFraction, setChatFraction] = useState(.37);
  useEffect(() => {
    const element = root.current; if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const browserOpen = Boolean(extraRightPanel?.open);
  const mapOpen = mapLayout !== 'conversation';
  const showTabs = mapOpen && browserOpen && !extraRightPanel?.detached;
  const showingBrowser = browserOpen && (!mapOpen || (showTabs && extraRightPanel?.activeTab === 'browser'));
  // Closing or detaching the map also restores the browser subscription and toolbar state.
  const selectTab = extraRightPanel?.onSelectTab;
  useLayoutEffect(() => {
    if (browserOpen && !mapOpen && extraRightPanel?.activeTab === 'map') selectTab?.('browser');
  }, [browserOpen, mapOpen, extraRightPanel?.activeTab, selectTab]);
  const layout: WorkspaceLayout = mapOpen
    ? mapLayout
    : browserOpen
      ? 'split'
      : 'conversation';
  const { available, narrow, minimum, maximum, fraction } = splitMetrics(width, chatFraction);
  const split = layout === 'split' && !narrow;
  const chatHidden = layout === 'map' || (layout === 'split' && narrow);
  useLayoutEffect(() => {
    onChatHidden?.(chatHidden ? (narrow ? 'narrow' : 'maximized') : null);
    return () => onChatHidden?.(null);
  }, [chatHidden, narrow, onChatHidden]);
  const rightHidden = layout === 'conversation';
  const resize = (pixels: number) => {
    const next = Math.min(maximum, Math.max(minimum, pixels / available));
    setChatFraction(next);
  };
  return <div ref={root} hidden={!active} className={`conversation-map-workspace layout-${layout}${narrow ? ' narrow-map-workspace' : ''}`} style={{ '--conversation-width': `${fraction * available}px` } as CSSProperties}>
    <div className="conversation-pane" hidden={chatHidden}>{children}</div>
    <div className="map-splitter" role="separator" aria-label="调整对话与右侧工作区宽度" aria-orientation="vertical" aria-valuemin={Math.round(minimum * 100)} aria-valuemax={Math.round(maximum * 100)} aria-valuenow={Math.round(fraction * 100)} aria-valuetext={`对话 ${Math.round(fraction * 100)}%，右侧工作区 ${Math.round((1 - fraction) * 100)}%`} tabIndex={split ? 0 : -1} hidden={!split} data-map-layout-control
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId) && root.current) resize(event.clientX - root.current.getBoundingClientRect().left); }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); resize(event.key === 'Home' ? 320 : event.key === 'End' ? available - 420 : fraction * available + (event.key === 'ArrowLeft' ? -24 : 24)); }}
    ><span /></div>
    {active && <aside inert={opening && !showingBrowser} className="situation-side-panel" aria-label={showingBrowser ? '托管浏览器工作区' : '地图工作区'} hidden={rightHidden}>
      {narrow && <p className="map-narrow-hint">窗口较窄，收起右侧面板即可返回对话。</p>}
      {showTabs && extraRightPanel && (
        <div className="mb-right-tabs" role="tablist" aria-label="右侧分栏切换">
          <button
            type="button"
            role="tab"
            aria-selected={!showingBrowser}
            className={`mb-right-tab${!showingBrowser ? ' is-active' : ''}`}
            onClick={() => extraRightPanel.onSelectTab('map')}
          >态势地图</button>
          <button
            type="button"
            role="tab"
            aria-selected={showingBrowser}
            className={`mb-right-tab${showingBrowser ? ' is-active' : ''}`}
            onClick={() => extraRightPanel.onSelectTab('browser')}
          >{extraRightPanel.browserLabel || '托管浏览器'}</button>
        </div>
      )}
      {showingBrowser ? extraRightPanel?.browserNode : panel}
    </aside>}
  </div>;
}
export function AnnotationHistoryLinks({message}:{message:PublicMessage}) {
  const map=useSituationMap();return map.enabled && message.selections?.annotationRefs?.length?<div className="evidence-map-links" aria-label="本条消息引用的标注版本">{message.selections.annotationRefs.map((item,index)=><button key={`${annotationKey(item.ref)}:${index}`} onClick={()=>map.openAnnotations({...item.ref,...(item.layerIds?{layerIds:item.layerIds}:{}),...(item.objectIds?{objectIds:item.objectIds}:{})})}>{item.title} · {annotationLabel(item.ref)}{item.objects.length?` · ${item.objects.map(object=>object.name).join('、')}`:''}</button>)}</div>:null;
}
export function MapLink({href,children,messages,external=false}:{href?:string;children:ReactNode;messages:PublicMessage[];external?:boolean}) {
  const map=useSituationMap();const match=verifiedReference(href,messageReferences(messages));
  if(map.enabled && match)return <button className="map-object-link" title={`在地图查看：${match.ref.objectId}`} onClick={()=>map.open(match)}>{children}<MapPin size={12} aria-hidden="true"/></button>;
  if(!external || href?.startsWith('/situation'))return <span>{children}</span>;
  return <a href={href}>{children}</a>;
}
export function EvidenceMapLinks({messages,onOpenMap}:{messages:PublicMessage[];onOpenMap?:()=>void}) {
  const map=useSituationMap();
  if (!map.enabled) return null;
  const refs=[...new Map(messageReferences(messages).map(item=>[item.href,item])).values()];
  const annotations=annotationMapEntries(messages);
  const spatial=spatialMapEntries(messages);
  const buttons=[
    ...spatial.map(result=><button key={result.resultRef} title="打开本次固定分析结果" onClick={()=>{map.openAnalysis(result);onOpenMap?.();}}><MapPin size={13} aria-hidden="true"/>{analysisLabels[result.operation]} · {analysisValue(result)}</button>),
    ...refs.map(item=><button key={item.href} title="打开当前来源态势；历史证据版本单独显示" onClick={()=>{map.open(item);onOpenMap?.();}}><MapPin size={13} aria-hidden="true"/>在地图查看 · {item.ref.objectId}{item.revision?` · 证据版本 ${item.revision}`:''}</button>),
    ...annotations.map(item=><button key={`${annotationKey(item.selection)}:${item.original}`} onClick={()=>{map.openAnnotations(item.selection);onOpenMap?.();}}><MapPin size={13} aria-hidden="true"/>{item.original?'查看原动作结果':item.publication?'查看发布标注':'查看本次标注'} · {annotationLabel(item.selection)}{item.selection.objectIds?` · ${item.selection.objectIds.length} 个对象`:''}</button>),
  ];
  if(!buttons.length)return null;
  return <div className="evidence-map-links" aria-label="地图操作结果">{buttons.slice(0,3)}{buttons.length>3?<details className="evidence-map-more"><summary>另有 {buttons.length-3} 个地图入口</summary><div className="evidence-map-links">{buttons.slice(3,100)}</div>{buttons.length>100?<p>仅显示前 100 个入口，请按对象缩小查询范围。</p>:null}</details>:null}</div>;
}
