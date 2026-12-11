import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type ReactNode } from 'react';
import { Move } from 'lucide-react';
import type { AnnotationFeature, AnnotationLayer } from '../../contracts/annotations';
import type { SituationGeometry } from '../../contracts/context';
import { validateAnnotationGeometry } from '../../contracts/annotation-geometry';
import { getMapSymbol } from '../../contracts/map-symbols';
import { symbolAssetUrl } from '../map-symbols';
import { SymbolPicker } from './SymbolPicker';
import { preserveUntouchedFields, sameValue, type FeatureLocation } from './edit-changes';
import { ResourceFields } from './ResourceFields';
import { AttributeRowsEditor, PointCoordinateInputs } from './StructuredInputs';
import { type ResourceEvidence, type TaskResource, decodeTaskResource, resourceEvidence } from '../../contracts/task-resources';
import { randomUUID } from '../random-uuid';

export interface FeatureHeadingEditor { objectId: string; change: (heading: number) => void }

interface FeatureEditorProps {
  evidenceChoices?: ResourceEvidence[];
  taskId?: string;
  headingEditor?: Ref<FeatureHeadingEditor>;
  feature?: AnnotationFeature;
  defaultPointCenter?: [number, number];
  externalGeometry?: { geometry: SituationGeometry; token: number };
  existing?: boolean;
  base?: FeatureLocation;
  layers: AnnotationLayer[];
  layerId: string;
  busy: boolean;
  canAdjustOnMap?: boolean;
  onAdjustOnMap?: (currentFeature: AnnotationFeature, currentLayerId: string) => void;
  save: (feature:AnnotationFeature,layerId:string)=>Promise<boolean>;
  cancel: (saved?:boolean)=>void;
  dirty: (value:boolean)=>void;
  preview: (value:AnnotationFeature|undefined,layerId:string)=>void;
  notice?: string;
  review?: ReactNode;
  saveDisabled?: boolean;
  cancelDisabled?: boolean;
}

// Unfinished JSON must still be compared as local input. Valid JSON compares by value.
function jsonInput(text:string):unknown {
  try { return JSON.parse(text); } catch { return text; }
}

export function FeatureEditor({
  evidenceChoices=[], taskId, headingEditor, feature, defaultPointCenter, externalGeometry,
  existing, base, layers, layerId, busy, canAdjustOnMap, onAdjustOnMap,
  save, cancel, dirty, preview, notice, review, saveDisabled, cancelDisabled,
}:FeatureEditorProps) {
  const fallbackCenter = defaultPointCenter ?? [116.4, 39.9];
  const [resource,setResource]=useState(feature?.resource);
  const [objectId]=useState(()=>feature?.objectId || randomUUID());
  const [role,setRole]=useState<AnnotationFeature['informationRole']>(feature ? feature.informationRole : 'plan');
  const [symbolId,setSymbolId]=useState(feature?.style?.symbolId || '');const [iconSize,setIconSize]=useState(feature?.style?.iconSize ?? 32);const [heading,setHeading]=useState(feature?.style?.heading?.toString() || '');const [lineEnd,setLineEnd]=useState(feature?.style?.lineEnd || 'none');
  const definition=getMapSymbol(symbolId);const pickerId=useId();const pickerButton=useRef<HTMLButtonElement>(null);const [pickerOpen,setPickerOpen]=useState(false);
  const [kind,setKind]=useState(feature?.kind || 'point'); const [name,setName]=useState(feature?.name || ''); const [note,setNote]=useState(feature?.note || ''); const [target,setTarget]=useState(layerId);
  const [coordinates,setCoordinates]=useState(()=>JSON.stringify(feature?.geometry.coordinates || fallbackCenter,null,2));
  const [seenGeoToken,setSeenGeoToken]=useState<number>();
  if(externalGeometry && externalGeometry.token!==seenGeoToken){
    setSeenGeoToken(externalGeometry.token);
    setCoordinates(JSON.stringify(externalGeometry.geometry.coordinates,null,2));
  }
  const [attributes,setAttributes]=useState(JSON.stringify(feature?.attributes || {},null,2));
  const [color,setColor]=useState(feature?.style?.color || '#416858'); const [fillColor,setFillColor]=useState(feature?.style?.fillColor || '#416858'); const [label,setLabel]=useState(feature?.style?.label || '');
  const [symbol,setSymbol]=useState(feature?.style?.symbol || 'circle'); const [lineStyle,setLineStyle]=useState(feature?.style?.lineStyle || 'solid'); const [size,setSize]=useState(feature?.style?.size ?? 7); const [width,setWidth]=useState(feature?.style?.width ?? 3); const [opacity,setOpacity]=useState(feature?.style?.opacity ?? 0.35);const [error,setError]=useState('');
  useImperativeHandle(headingEditor,()=>({objectId,change(value){if(!busy && kind==='point' && definition?.orientation==='heading'){setHeading(String(value));setError('');}}}),[objectId,busy,kind,definition]);
  const style={
    ...feature?.style,color:color.toLowerCase(),fillColor:fillColor.toLowerCase(),label:label.trim(),symbol,lineStyle,size,width,opacity,
    symbolId:kind==='point'&&symbolId?symbolId:undefined,iconSize:kind==='point'&&symbolId?iconSize:undefined,
    heading:kind==='point'&&definition?.orientation==='heading'&&heading!==''?Number(heading):undefined,
    lineEnd:kind==='line'?lineEnd:undefined,
  };
  const fields={...feature,objectId,kind,name:name.trim(),note:note.trim(),informationRole:role,style,resource};
  const [initial]=useState<AnnotationFeature>(()=>({...fields,attributes:feature?.attributes || {},geometry:feature?.geometry || {type:'Point',coordinates:fallbackCenter}}));
  const geometryInput={type:kind==='line'?'LineString':kind==='polygon'?'Polygon':'Point',coordinates:jsonInput(coordinates)};
  const formValue={...fields,geometry:geometryInput,attributes:jsonInput(attributes)};
  const original={...initial,geometry:base?.feature.geometry ?? initial.geometry};
  const isDirty=existing===false || target!==(base?.layerId ?? layerId) || !sameValue(original,formValue);
  // Notify on subsequent field edits too, so a comparison never confirms stale inputs.
  const changed=useEffectEvent(dirty);
  const styleAndResource=JSON.stringify([style,resource]);
  useLayoutEffect(()=>{changed(isDirty);},[isDirty,kind,name,note,role,target,coordinates,attributes,styleAndResource]);
  const preserve=(value:AnnotationFeature)=>feature?preserveUntouchedFields(feature,initial,value):value;
  // Share the server's bounded geometry validator: invalid coordinate text stays input-only.
  let previewValue:AnnotationFeature | undefined;
  try { const geometry=validateAnnotationGeometry(geometryInput,kind);if(!symbolId || definition && Number.isFinite(iconSize) && iconSize>=20 && iconSize<=64 && (heading==='' || Number.isFinite(Number(heading))&&Number(heading)>=0&&Number(heading)<360)) previewValue=preserve({...fields,geometry,name:name.trim() || '未命名草稿',attributes:initial.attributes}); } catch { /* Invalid coordinate text must not become a map object. */ }
  const previewKey=JSON.stringify(previewValue || null);
  useEffect(()=>{preview(JSON.parse(previewKey) || undefined,target);},[previewKey,target,preview]);
  function replaceSymbol(id:string) {
    if(id!==symbolId){setSymbolId(id);setHeading('');setError('');}
    setPickerOpen(false);
    pickerButton.current?.focus();
  }
  function updateResource(value:TaskResource) {
    // The empty resource controls also represent older objects with no resource field.
    const next={...value};
    if(!initial.resource?.taskRelations && next.taskRelations?.length===0)delete next.taskRelations;
    setResource(!initial.resource && sameValue(next,{meaning:'unspecified'}) ? undefined : next);
  }
  async function submit() {
    try {
      const coords=JSON.parse(coordinates);const attrs=JSON.parse(attributes);
      if (!attrs || typeof attrs!=='object' || Array.isArray(attrs) || Object.values(attrs).some(value=>value!==null && !['string','number','boolean'].includes(typeof value))) throw new Error('业务属性必须是键值对象，值支持文字、数字、布尔值或 null。');
      if(!name.trim())throw new Error('请输入对象名称。');
      if (kind==='point' && symbolId && (!definition || !Number.isFinite(iconSize) || iconSize<20 || iconSize>64 || heading!=='' && (!Number.isFinite(Number(heading)) || Number(heading)<0 || Number(heading)>=360))) throw new Error('请检查标号、尺寸（20–64 px）和方向（0 至小于 360°）。');
      const geometry={type:kind==='point'||kind==='text'?'Point':kind==='line'?'LineString':'Polygon',coordinates:coords} as SituationGeometry;
      if(resource)decodeTaskResource(resource);
      const saved=await save(preserve({...fields,attributes:attrs,geometry}),target);
      if(saved){dirty(false);cancel(true);}
    }catch(error){setError(error instanceof Error?error.message:'坐标格式无效。');}
  }
  const adjustLabel = kind === 'line' || kind === 'polygon' ? '在图上调整顶点' : '在图上拖动位置';
  return <form className="annotation-feature-form" aria-label="标注对象编辑" onSubmit={event=>{event.preventDefault();void submit();}} onChange={()=>setError('')}>
    <div className="annotation-feature-fields">{notice&&<p className="annotation-edit-notice" role="status">{notice}</p>}{review}<fieldset disabled={busy}>
    {kind==='point'&&<><div className="annotation-current-symbol">{definition?<img src={symbolAssetUrl(definition.id)} alt="" width="36" height="36"/>:<span aria-hidden="true" className={`annotation-symbol ${symbol}`} style={{width:20,height:20,background:color}}/>}<div><strong>{definition?.name || '普通点'}</strong>{definition&&<small>{definition.sourceKind==='standard'?`标准 ${definition.standardRef}`:'应用扩展'}{definition.orientation==='upright'?' · 固定直立':''}</small>}</div><button ref={pickerButton} type="button" aria-label="更换图标" aria-expanded={pickerOpen} aria-controls={pickerId} onClick={()=>setPickerOpen(!pickerOpen)}>更换</button></div><div id={pickerId} className="annotation-symbol-replacement" hidden={!pickerOpen} onChange={event=>event.stopPropagation()} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing&&event.target instanceof HTMLInputElement)event.preventDefault();}}><SymbolPicker value={symbolId} select={replaceSymbol}/>{symbolId&&<button type="button" onClick={()=>replaceSymbol('')}>改用普通点</button>}</div></>}
    <label>对象名称<input value={name} maxLength={200} onChange={e=>setName(e.target.value)}/></label>
    <div className={`annotation-primary-fields${kind==='point'&&definition?.orientation==='heading'?' has-heading':''}`}><label>信息性质<select value={role || ''} onChange={event=>setRole(event.target.value as AnnotationFeature['informationRole'] || undefined)}><option value="" disabled={!!feature?.informationRole}>未注明</option><option value="plan">拟定方案</option><option value="assessment">研判</option><option value="observation">现场记录</option></select></label>{kind==='point'&&definition?.orientation==='heading'&&<label>真北方向（°）<input type="number" min="0" max="359.99" step="any" value={heading} placeholder="未设置" onChange={event=>setHeading(event.target.value)}/></label>}</div>
    {kind==='point'&&definition?.orientation==='heading'&&<p className="annotation-direction-hint">可拖动图上手柄；0° 为真北。</p>}
    {canAdjustOnMap && previewValue && onAdjustOnMap && (
      <div className="annotation-inline-map-adjust">
        <button type="button" onClick={() => onAdjustOnMap(previewValue!, target)}>
          <Move size={14} aria-hidden="true" />{adjustLabel}
        </button>
      </div>
    )}
    <details className="annotation-more-properties" open={!feature}><summary>更多属性</summary>
      {!feature&&<label>对象类型<select value={kind} onChange={e=>{const value=e.target.value as AnnotationFeature['kind'];const [cx,cy]=fallbackCenter;setKind(value);setCoordinates(value==='line'?JSON.stringify([[cx,cy],[Math.round((cx+0.01)*1e6)/1e6,Math.round((cy+0.01)*1e6)/1e6]],null,2):value==='polygon'?JSON.stringify([[[cx,cy],[Math.round((cx+0.01)*1e6)/1e6,cy],[Math.round((cx+0.01)*1e6)/1e6,Math.round((cy+0.01)*1e6)/1e6],[cx,cy]]],null,2):JSON.stringify([cx,cy],null,2));}}><option value="point">点</option><option value="line">线</option><option value="polygon">面</option><option value="text">文字注记</option></select></label>}
      {kind==='polygon'&&<label>应用区域模板<select defaultValue="" onChange={event=>{if(!event.target.value)return;setColor(event.target.value==='search'?'#416858':'#a26913');setFillColor(event.target.value==='search'?'#416858':'#a26913');setLineStyle('dashed');setOpacity(0.18);if(!name || name==='新标注')setName(event.target.value==='search'?'搜救区域':'警戒区域');}}><option value="">自定义区域</option><option value="search">搜救区域（应用表达）</option><option value="warning">警戒区域（应用表达）</option></select></label>}
      <div className="annotation-style-fields">
        {kind==='point'&&!!symbolId&&<label>图标尺寸（px）<input type="number" min="20" max="64" value={iconSize} onChange={event=>setIconSize(Number(event.target.value))}/></label>}
        <label>{kind==='text'||kind==='point'&&!!symbolId?'标签颜色':'颜色'}<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
        {kind==='point'&&!symbolId&&<><label>点大小<input type="number" min="1" max="40" value={size} onChange={e=>setSize(Number(e.target.value))}/></label><label>点符号<select value={symbol} onChange={e=>setSymbol(e.target.value as typeof symbol)}><option value="circle">圆</option><option value="square">方</option><option value="triangle">三角</option></select></label></>}
        {(kind==='line'||kind==='polygon')&&<><label>线宽<input type="number" min="1" max="20" value={width} onChange={e=>setWidth(Number(e.target.value))}/></label><label>线型<select value={lineStyle} onChange={e=>setLineStyle(e.target.value as typeof lineStyle)}><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label></>}
        {kind==='polygon'&&<><label>填充色<input type="color" value={fillColor} onChange={e=>setFillColor(e.target.value)}/></label><label>填充透明度<input type="number" min="0" max="1" step="0.05" value={opacity} onChange={e=>setOpacity(Number(e.target.value))}/></label></>}
        {kind==='line'&&<label>路线末端<select value={lineEnd} onChange={event=>setLineEnd(event.target.value as typeof lineEnd)}><option value="none">普通路线</option><option value="arrow">方向箭头</option></select></label>}
      </div>
      <label>地图标签<input value={label} onChange={e=>setLabel(e.target.value)}/></label>
      <label>所属图层<select value={target} onChange={e=>setTarget(e.target.value)}>{layers.map(layer=><option key={layer.layerId} value={layer.layerId}>{layer.name}</option>)}</select></label>
      <label>备注<textarea rows={2} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <details open={!feature}><summary>坐标</summary>
        {(kind==='point'||kind==='text') && <PointCoordinateInputs coordinates={coordinates} onChange={setCoordinates} />}
        <label>坐标 JSON（经度在前）<textarea rows={4} value={coordinates} onChange={e=>setCoordinates(e.target.value)}/></label>
        <p className="resource-help">经度在前。面使用单个闭合环，不支持带洞面。</p>
      </details>
      <details><summary>业务属性</summary>
        <AttributeRowsEditor attributes={attributes} onChange={setAttributes} />
        <label>业务属性 JSON<textarea rows={3} value={attributes} onChange={e=>setAttributes(e.target.value)}/></label>
      </details>
      {feature?.sourceRefs?.length ? <details><summary>来源关联 · 快照，不自动跟随</summary>{feature.sourceRefs.map(ref=><p key={JSON.stringify([ref.systemId,ref.objectType,ref.objectId])}>{ref.systemId} / {ref.objectType} / {ref.objectId}{ref.revision!==undefined?` · r${ref.revision}`:''}</p>)}</details>:null}
      <ResourceFields taskId={taskId} value={resource} original={initial.resource} change={updateResource} association={feature?.resourceAssociation} evidenceChoices={[...resourceEvidence(feature?.resource),...(feature?.sourceRefs||[]).filter(ref=>ref.revision!==undefined).map(({revision,queriedAt,...ref})=>{void queriedAt;return {kind:'source' as const,ref,revision:revision!};}),...evidenceChoices]}/>
      <p className="resource-help">保存至会话草稿；发布或采用不代表已到场。</p>
    </details>
    </fieldset></div>
    <fieldset className="annotation-feature-footer">{error&&<p role="alert">{error}</p>}<div className="annotation-actions"><button type="submit" disabled={busy || saveDisabled}>保存对象</button><button type="button" disabled={cancelDisabled} onClick={()=>cancel()}>取消编辑</button></div></fieldset>
  </form>;
}
