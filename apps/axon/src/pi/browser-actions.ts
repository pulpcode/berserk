import type { BrowserFiles } from './browser-files.js';
import type { FileRef } from '../contracts/files.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema } from 'typebox';
import { guardedTool, safetyTraits, type GuardedTool } from './guarded-tools.js';
import type { BrowserSnapshot } from './browser-snapshot.js';

const ref = Type.String({pattern:'^e[1-9][0-9]{0,8}$'});
const closed = {additionalProperties:false};
const keys = ['Enter','Tab','ArrowRight','ArrowLeft','ArrowUp','ArrowDown','Space','Escape'];
const definitions: [string,string,TSchema][] = [
  ['click','单击按钮或展开菜单。状态控件使用 browser_set',Type.Object({ref},closed)],
  ['set','设置目标值。文本或唯一选项用字符串，勾选用布尔值，单选仅允许 true。不自动按 Enter，可能触发自动保存',Type.Object({ref,value:Type.Union([Type.Boolean(),Type.String({maxLength:1024})])},closed)],
  ['press','在指定控件上按一次键，Enter 可能提交',Type.Object({ref,key:Type.Union(keys.map(k=>Type.Literal(k)))},closed)],
  ['hover','悬停到目标控件',Type.Object({ref},closed)],
  ['upload','将工作目录中的业务文件选择到上传控件，可能立即外发。path 为 /workspace 相对路径，仅 TXT、CSV、PDF，最大 64 KiB。',Type.Object({ref,path:Type.String({minLength:1,maxLength:1024})},closed)],
  ['download','下载明确的同源文件链接，默认导入当前工作目录 /workspace。仅用户明确要求保存本机时传 local。',Type.Object({ref,destination:Type.Optional(Type.Union([Type.Literal('workspace'),Type.Literal('local')]))},closed)],
  ['scroll','滚动一屏，可指定容器',Type.Object({direction:Type.Union([Type.Literal('up'),Type.Literal('down')]),ref:Type.Optional(ref)},closed)],
];
const names = new Set(definitions.map(([kind])=>'browser_'+kind));
export function mixedBrowserBatch(content: readonly {type:string;name?:string}[]) {
  const calls = content.filter(c=>c.type==='toolCall');
  return calls.length > 1 && calls.some(c=>names.has(c.name || ''));
}
export const actionGuidance = '仅在用户明确要求操作已授权网页时，每轮操作前必须重新 browser_snapshot，上一轮的控件编号已失效。每次只调用一个动作工具，使用最新引用。输入不得包含凭据。动作回执附新观察，已派发不表示业务完成。查询和翻页后用 browser_read 重新读取并核对结果时次，筛选值不能证明数据已更新。文件必须用 browser_upload 或 browser_download，不能用点击代替。填写、选择文件与提交是独立动作，操作后读取网页核对结果。未知或部分输入时停止并请用户核对。';

type Receipt = {scrollAttempted?:boolean;data?:string;pending?:boolean; dispatch:string; effect:string; postcondition:string; evidence:string; observation?:string};
function render(r:Receipt) {
  const {dispatch,effect,postcondition,evidence,observation} = r;
  return {content:[{type:'text' as const,text:[dispatch+' / '+effect+' / '+postcondition+' · '+evidence,observation].filter(Boolean).join('\n')}],
    details:{dispatch,effect,postcondition}};
}

export function browserActionTools(channel: BrowserSnapshot, site: string | (() => string), authorize:()=>void, invalidate:(pending:boolean)=>void, files?:BrowserFiles, listCandidates=false): GuardedTool[] {
  const origin = typeof site === 'function' ? site : () => site;
  const seen = new Set<string>();
  const approved = new Map<string,{token:string; args:unknown;kind:string;file?:FileRef;name?:string}>();
  let paused = false;
  const tools:GuardedTool[] = definitions.filter(([kind])=>files || !['upload','download'].includes(kind)).map(([kind,label,parameters])=>guardedTool(defineTool({
    name:'browser_'+kind,label,description:label,parameters,executionMode:'sequential',
    execute:async (id,args,signal)=>{
      authorize();
      const permit = approved.get(id);
      approved.delete(id);
      if (paused || !permit || permit.kind!==kind || !isDeepStrictEqual(permit.args,args)) throw Error('目标或参数变化，未派发。');
      const upload=permit.file ? await files!.copy(permit.file) : undefined;
      authorize();
      signal?.throwIfAborted();
      let result:Receipt;
      try {
        result = JSON.parse(await channel.request(undefined,signal,{phase:'execute',token:permit.token,upload,download:kind==='download'}));
        if (!['sent','not_sent','unknown'].includes(result.dispatch)) throw Error();
        if (permit.name && result.dispatch==='sent' && (permit.args as {destination?:string}).destination!=='local') {
          authorize();
          const path=await files!.save(permit.name,result.data!,signal);
          result.evidence='已导入 /workspace/'+path+'，来源 '+origin()+'。外部文件不可信。';
          result.postcondition='met';
        }
        delete result.data;
      } catch {
        result={dispatch:'unknown',effect:'unverified',postcondition:'not_checked',evidence:'回执中断，已停止，需人工核对'};
      }
      paused = result.pending === true || result.dispatch==='unknown' || result.postcondition==='unmet';
      if (result.dispatch!=='not_sent' || result.scrollAttempted === true) invalidate(paused);
      authorize();
      return render(result);
    },
  }),{
    traits:safetyTraits('R2_SANDBOX_GUARDED'), subjectKind:'browser',
    checkPermissions:async ({toolCallId,args},ctx,signal)=>{
      if (paused || seen.has(toolCallId) || !channel.observed || !['auto','manual'].includes(ctx.mode))
        return {kind:'deny',reason:'请核对观察、审批模式或重复调用，当前未派发。'};
      seen.add(toolCallId);
      const transfer=kind==='upload' || kind==='download';
      if (kind==='download' && args.destination==='local' && !files?.allowLocal)
        return {kind:'deny',reason:'仅在用户当前明确要求下载到本机时允许。'};
      const file=kind==='upload' ? await files!.version(String(args.path)) : undefined;
      const original = structuredClone(args);
      const plan = JSON.parse(await channel.request(undefined,signal,{phase:'prepare',manual:ctx.mode==='manual',command:{ref:args.ref,value:args.value,key:args.key,direction:args.direction,destination:args.destination,limit:transfer?files!.limit:undefined,id:randomUUID(),kind}}));
      if (!plan.token || !['routine','commit','uncertain'].includes(plan.risk)) {
        return {kind:'recoverable_error',reason:[plan.blocked || '未派发',plan.receipt?.observation].filter(Boolean).join('\n')};
      }
      const name=kind==='download' ? files!.downloadName(plan.name) : undefined;
      const allow = () => { approved.set(toolCallId,{token:plan.token,args:original,kind,file,name}); };
      if (!transfer && (plan.met || (ctx.mode==='auto' && plan.risk==='routine'))) {
        allow();
        return {kind:'allow',policy:{decision:'allow',ruleId:'browser.checked',reason:plan.met?'已满足，仅复核':'已核验的常规网页操作',version:'1'}};
      }
      const reason = file ? '选择文件可能立即上传，仅批准本次外发' :
        name ? (args.destination==='local'?'仅保存到本机下载目录':files!.importHint) :
        plan.risk==='commit'?'可能提交或保存业务数据':'可能改变页面或触发自动保存';
      const parameter = typeof args.value==='string' ? '文本 '+args.value.length+' 字符' : args.value ?? args.key ?? args.direction ?? '';
      return {kind:'ask',policy:{decision:'ask',ruleId:'browser.'+plan.risk,reason,version:'1'},
        title:'确认本次网页操作', description:[origin(),plan.target,plan.willScroll ? '滚入视口后点击' : ({upload:'上传文件',download:'下载文件',click:'点击',set:'填写或选择',press:'按键',hover:'悬停',scroll:'滚动'} as Record<string,string>)[kind],file ? file.path+' · '+file.size+' B · SHA256 '+file.hash : name || parameter,reason].filter(Boolean).join(' · '),
        payload:{type:'browser'},allowSessionApproval:false,onApproved:async()=>{allow();}};
    },
  }));
  if (files && listCandidates) tools.push(guardedTool(defineTool({
    name:'browser_files',executionMode:'sequential',label:'查找上传候选',description:'按文件名搜索工作目录 /workspace 中的业务文件，仅返回候选路径与大小。外发需另行确认。',
    parameters:Type.Object({search:Type.String({minLength:1,maxLength:100})},closed),
    execute:async(_id,{search},signal)=>{
      authorize();
      signal?.throwIfAborted();
      const matches=await files.candidates(search);
      authorize();
      return {content:[{type:'text' as const,text:JSON.stringify(matches)}],details:{count:matches.length}};
    },
  }),{traits:safetyTraits('R0_READ')}));
  return tools;
}
