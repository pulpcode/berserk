import type { TaskResource, ResourceEvidence, ResourceAssociation } from '../../contracts/task-resources';
import { RESOURCE_CATEGORIES } from '../../contracts/task-resources';
import { editEvidenceNote } from './edit-changes';
import { IsoDateTimeField } from './StructuredInputs';

export const resourceCategoryLabels: Record<string,string> = {vehicle:'车辆',fire_engine:'消防车',vessel:'船舶',rescue_boat:'救援船',facility:'设施',hydrant:'消火栓',unknown:'未知'};
export const resourceRelationLabels: Record<string,string> = {all:'全部',assigned:'已分配',potential_support:'潜在支援',related:'任务相关',unconfirmed:'未确认'};
export const availabilityLabels: Record<string,string> = {all:'全部',available:'可用',unavailable:'不可用',unknown:'未知',conflict:'冲突'};
type Fact = {evidence:ResourceEvidence[];reportedAt?:string;effectiveAt?:string;validUntil?:string;conditions?:string[]};
function Basis<T extends Fact>({name,value,original,onChange,choices}:{name:string;value:T;original?:Fact;onChange:(value:T)=>void;choices:ResourceEvidence[]}) {
  const declarations=value.evidence.filter(e=>e.kind==='declaration');
  return <details><summary>{name}的依据、时间与条件</summary>
    {value.evidence.filter(e=>e.kind!=='declaration').map((e,i)=><p key={i} className="resource-help">{e.kind==='source'?`来源 ${e.ref.systemId} / ${e.ref.objectId} · r${e.revision}`:`固定标注 ${e.objectId}`}<button type="button" onClick={()=>onChange({...value,evidence:value.evidence.filter(item=>item!==e)})}>移除此依据</button></p>)}
    <label>{name}依据说明<textarea value={declarations.map(e=>e.note).join('\n')} maxLength={1000} onChange={e=>onChange({...value,evidence:editEvidenceNote(value.evidence,original?.evidence,e.target.value)})}/></label>
    {choices.length>0&&<label>添加已有依据<select value="" onChange={e=>{if(e.target.value==='')return;const chosen=choices[Number(e.target.value)];if(chosen&&!value.evidence.some(item=>JSON.stringify(item)===JSON.stringify(chosen)))onChange({...value,evidence:[...value.evidence,chosen]});}}><option value="">选择已保存对象的依据</option>{choices.map((e,i)=><option key={i} value={i}>{e.kind==='source'?`${e.ref.systemId} / ${e.ref.objectId} · r${e.revision}`:e.kind==='annotation'?`固定标注 ${e.objectId}`:e.note}</option>)}</select></label>}
    <p className="resource-help">至少填写一项依据。用户声明不等于来源系统已认证。</p>
    {(['reportedAt','effectiveAt','validUntil'] as const).map((key,i)=><IsoDateTimeField key={key} label={['报告时间','生效时间','失效时间'][i]!} value={value[key]??''} onChange={nextVal=>{const next={...value};if(nextVal)next[key]=nextVal;else delete next[key];onChange(next);}}/>)}
    <label>适用条件（每行一项）<textarea value={value.conditions?.join('\n')??''} onChange={e=>{const next={...value};const conditions=e.target.value.split('\n').filter(Boolean);if(conditions.length || original?.conditions?.length===0)next.conditions=conditions;else delete next.conditions;onChange(next);}}/></label>
  </details>;
}
export function ResourceFields({value,original,change,taskId,association,evidenceChoices=[]}:{value?:TaskResource;original?:TaskResource;change:(value:TaskResource)=>void;taskId?:string;association?:ResourceAssociation;evidenceChoices?:ResourceEvidence[]}) {
 const update=(part:Partial<TaskResource>)=>change({...value,meaning:value?.meaning??'unspecified',...part});
 const relation=value?.taskRelations?.find(r=>r.taskId===taskId);
 const originalRelation=original?.taskRelations?.find(r=>r.taskId===taskId);
 const setRelation=(next:NonNullable<TaskResource['taskRelations']>[number]|undefined)=>{
   const relations=[...(value?.taskRelations??[])];
   const index=relations.findIndex(item=>item.taskId===taskId);
   if(index>=0 && next)relations[index]=next;
   else if(index>=0)relations.splice(index,1);
   else if(next){
     const originalIndex=original?.taskRelations?.findIndex(item=>item.taskId===taskId) ?? -1;
     relations.splice(originalIndex>=0 ? originalIndex : relations.length,0,next);
   }
   update({taskRelations:relations});
 };
 function chooseRelation(choice:string){
   if(!choice || !taskId){setRelation(undefined);return;}
   const previous=relation ?? (originalRelation?.relation===choice ? originalRelation : undefined);
   setRelation({...previous,taskId,relation:choice as NonNullable<TaskResource['taskRelations']>[number]['relation'],evidence:previous?.evidence??[]});
 }
 function chooseAvailability(choice:string){
   const previous=value?.availability ?? (original?.availability?.state===choice ? original.availability : undefined);
   update({availability:choice?{...previous,state:choice as NonNullable<TaskResource['availability']>['state'],evidence:previous?.evidence??[]}:undefined});
 }
 function choosePosition(choice:string){
   const previous=value?.position ?? (original?.position?.meaning===choice ? original.position : undefined);
   update({position:choice?{...previous,meaning:choice as NonNullable<TaskResource['position']>['meaning'],appliesTo:previous?.appliesTo??'unknown',evidence:previous?.evidence??[]}:undefined});
 }
 return <details className="annotation-resource-fields"><summary>资源信息{value?' · 已填写':' · 可选'}</summary>
 <p className="resource-help">普通标绘不必填写。信息用于分析，不代表调度批准或已到场。</p>
 <label>标注代表什么<select value={value?.meaning??'unspecified'} onChange={e=>update({meaning:e.target.value as TaskResource['meaning']})}><option value="unspecified">未注明</option><option value="actual_resource">实际资源</option><option value="planned_location">计划位置</option><option value="annotation">普通标注</option></select></label>
 <label>资源类别<select value={value?.category??''} onChange={e=>update({category:e.target.value as TaskResource['category']||undefined})}><option value="">未填写</option>{RESOURCE_CATEGORIES.map(c=><option key={c} value={c}>{resourceCategoryLabels[c]}</option>)}</select></label>
 <label>单个资源还是汇总<select value={value?.granularity??''} onChange={e=>update({granularity:e.target.value as TaskResource['granularity']||undefined})}><option value="">未填写</option><option value="individual">单个资源</option><option value="aggregate">汇总数量</option><option value="unknown">未知</option></select></label>
 <label><input type="checkbox" checked={!!value?.quantity} onChange={e=>update({quantity:e.target.checked?original?.quantity??{value:null,unit:'unknown',meaning:'entities',scope:'',evidence:[]}:undefined})}/>填写数量</label>
 {value?.quantity&&<div className="resource-fact"><label>数量（留空为未知）<input type="number" min="0" step="1" value={value.quantity.value??''} onChange={e=>update({quantity:{...value.quantity!,value:e.target.value===''?null:Number(e.target.value)}})}/></label><label>单位<select value={value.quantity.unit} onChange={e=>update({quantity:{...value.quantity!,unit:e.target.value as NonNullable<TaskResource['quantity']>['unit']}})}>{['辆','艘','处','个','条','unknown'].map(u=><option key={u} value={u}>{u==='unknown'?'未知':u}</option>)}</select></label><label>数量含义<select value={value.quantity.meaning} onChange={e=>update({quantity:{...value.quantity!,meaning:e.target.value as NonNullable<TaskResource['quantity']>['meaning']}})}><option value="entities">实体数量</option><option value="available">可用量</option><option value="records">记录条数</option></select></label><label>数量范围<input value={value.quantity.scope} maxLength={128} placeholder="例如港区一队" onChange={e=>update({quantity:{...value.quantity!,scope:e.target.value}})}/></label><Basis name="数量" value={value.quantity} original={original?.quantity} choices={evidenceChoices} onChange={quantity=>update({quantity})}/></div>}
 {taskId&&<><label>与当前任务的关系<select value={relation?.relation??''} onChange={e=>chooseRelation(e.target.value)}><option value="">未填写</option>{['related','assigned','potential_support','unconfirmed'].map(r=><option key={r} value={r}>{resourceRelationLabels[r]}</option>)}</select></label>{relation&&<Basis name="任务关系" value={relation} original={originalRelation} choices={evidenceChoices} onChange={setRelation}/>}</>}
 <label>可用状态<select value={value?.availability?.state??''} onChange={e=>chooseAvailability(e.target.value)}><option value="">未填写</option>{['available','unavailable','unknown'].map(a=><option key={a} value={a}>{availabilityLabels[a]}</option>)}</select></label>
 {value?.availability&&<Basis name="可用状态" value={value.availability} original={original?.availability} choices={evidenceChoices} onChange={availability=>update({availability})}/>}
 <label>位置含义<select value={value?.position?.meaning??''} onChange={e=>choosePosition(e.target.value)}><option value="">未填写</option><option value="actual">实际位置</option><option value="planned">计划位置</option><option value="estimated">估计位置</option><option value="unknown">未知</option></select></label>
 {value?.position&&<><label>位置代表<select value={value.position.appliesTo} onChange={e=>update({position:{...value.position!,appliesTo:e.target.value as NonNullable<TaskResource['position']>['appliesTo']}})}><option value="resource">资源本身</option><option value="site">站点</option><option value="unknown">未知</option></select></label><Basis name="位置" value={value.position} original={original?.position} choices={evidenceChoices} onChange={position=>update({position})}/></>}
 {association&&<p className="resource-help">来源实体关联（只读）：{association.source.systemId} / {association.source.objectId} · 实体 {association.entityId} · 导入修订 {association.sourceRevision}。修改资源含义或类别可能解除关联。</p>}
 </details>;
}
