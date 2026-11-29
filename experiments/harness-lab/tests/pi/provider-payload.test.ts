import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { PiLab } from '../../src/pi/lab.js';
import { testConfig } from './fake-runtime.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.unstubAllGlobals(); });
interface WireMessage { role: string; content: string | Array<{ type: string; text: string }> | null }
const textOf = (message: WireMessage) => typeof message.content === 'string' ? message.content : message.content?.map(block => block.text).join('') || '';
it('applies unified D1+ transient reminders only on instruction change or same-turn update without mutating native history', async () => {
  const payloads: Array<{ messages: WireMessage[]; thinking: { type: string } }> = [];
  let oldHash = '';
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    const body = init?.body ?? (input instanceof Request ? await input.text() : '');
    payloads.push(JSON.parse(String(body)));
    const update = payloads.length === 1;
    const delta = update ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-update', type: 'function', function: { name: 'instructions_update', arguments: JSON.stringify({ fileId: 'workspace', content: 'WIRE_NEW_RULE', expectedHash: oldHash }) } }] } : { role: 'assistant', content: 'HTTP 完成' };
    const data = [
      { id: 'fake-completion', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason: null }] },
      { id: 'fake-completion', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash', choices: [{ index: 0, delta: {}, finish_reason: update ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } },
    ];
    return new Response(data.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  });
  const dir = await mkdtemp(join(tmpdir(), 'berserk-payload-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const config = testConfig(dir, { provider: 'deepseek', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' }); const lab = await PiLab.create(config); cleanup.push(() => lab.close());
  const session = await lab.createSession();
  const initial = await lab.resources.readInstruction(session.workspaceId, 'workspace');
  oldHash = (await lab.resources.updateInstruction(session.workspaceId, 'workspace', 'WIRE_OLD_RULE', initial.hash)).hash;
  const first = lab.start(session.id, '第一轮：修改约定'); await first.run(() => {});
  expect((await lab.resources.readInstruction(session.workspaceId, 'workspace')).content).toBe('WIRE_NEW_RULE');
  await lab.start(session.id, '第二轮：新规则首轮').run(() => {});
  await lab.start(session.id, '第三轮：未变更零尾注').run(() => {});
  const latest = await lab.resources.readInstruction(session.workspaceId, 'workspace');
  await lab.resources.updateInstruction(session.workspaceId, 'workspace', '', latest.hash);
  await lab.start(session.id, '第四轮：清空后').run(() => {});
  expect(lab.get(session.id).lastResult?.status).toBe('succeeded');
  expect(payloads).toHaveLength(5);

  // Every OpenAI request has exactly one top system message; never mid-stream system or legacy host_request_instructions.
  for (const payload of payloads) {
    expect(payload.messages.filter(message => message.role === 'system')).toHaveLength(1);
    expect(JSON.stringify(payload)).not.toContain('<host_request_instructions>');
  }

  // Turn 1 initial call: zero tail reminder; top system carries WIRE_OLD_RULE.
  expect(textOf(payloads[0].messages[0])).toContain('WIRE_OLD_RULE');
  expect(textOf(payloads[0].messages[0])).not.toContain('WIRE_NEW_RULE');
  expect(textOf(payloads[0].messages.filter(m => m.role === 'user').at(-1)!)).toBe('第一轮：修改约定');

  // Turn 1 continuation after instructions_update: locks reply to WIRE_OLD_RULE via transient <system-reminder>.
  expect(textOf(payloads[1].messages[0])).toContain('WIRE_OLD_RULE');
  expect(textOf(payloads[1].messages[0])).not.toContain('WIRE_NEW_RULE');
  const turn1LockUser = textOf(payloads[1].messages.filter(m => m.role === 'user').at(-1)!);
  expect(turn1LockUser).toContain('第一轮：修改约定');
  expect(turn1LockUser).toContain('[同轮快照锁定提醒]');
  expect(turn1LockUser).toContain('WIRE_OLD_RULE');
  expect(turn1LockUser).not.toContain('WIRE_NEW_RULE');

  // Turn 2 (changed WIRE_OLD_RULE -> WIRE_NEW_RULE): top updated + one update <system-reminder>.
  expect(textOf(payloads[2].messages[0])).toContain('WIRE_NEW_RULE');
  const turn2User = textOf(payloads[2].messages.filter(m => m.role === 'user').at(-1)!);
  expect(turn2User).toContain('第二轮：新规则首轮');
  expect(turn2User).toContain('[工作区规则变更声明：已更新]');
  expect(turn2User).toContain('WIRE_NEW_RULE');
  expect(turn2User).not.toContain('WIRE_OLD_RULE');

  // Turn 3 (unchanged WIRE_NEW_RULE): zero tail reminder for optimal KV cache.
  expect(textOf(payloads[3].messages[0])).toContain('WIRE_NEW_RULE');
  expect(textOf(payloads[3].messages.filter(m => m.role === 'user').at(-1)!)).toBe('第三轮：未变更零尾注');

  // Turn 4 (cleared WIRE_NEW_RULE -> ""): top cleared + one cleared <system-reminder>.
  expect(textOf(payloads[4].messages[0])).not.toContain('WIRE_NEW_RULE');
  const turn4User = textOf(payloads[4].messages.filter(m => m.role === 'user').at(-1)!);
  expect(turn4User).toContain('第四轮：清空后');
  expect(turn4User).toContain('[工作区规则变更声明：已清空]');
  expect(turn4User).not.toContain('WIRE_NEW_RULE');
  expect(turn4User).not.toContain('WIRE_OLD_RULE');
  // Earlier user turns in wire history must never accumulate prior transient reminders.
  const priorUsers = payloads[4].messages.filter(m => m.role === 'user').slice(0, -1).map(textOf);
  expect(priorUsers).toEqual(['第一轮：修改约定', '第二轮：新规则首轮', '第三轮：未变更零尾注']);

  expect(lab.get(session.id).messages.filter(message => message.role === 'user').map(message => message.text))
    .toEqual(['第一轮：修改约定', '第二轮：新规则首轮', '第三轮：未变更零尾注', '第四轮：清空后']);
  expect(lab.getRequestResources(session.id, first.requestId)).toMatchObject({ status: 'available', instructions: [{ fileId: 'common' }, { fileId: 'workspace', content: 'WIRE_OLD_RULE' }] });
  for (const file of await readdir(join(dir, 'sessions'))) {
    const native = await readFile(join(dir, 'sessions', file), 'utf8');
    expect(native).not.toContain('host_request_instructions');
    expect(native).not.toContain('<system-reminder>');
    const users = native.trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.type === 'message' && entry.message.role === 'user');
    expect(users).toHaveLength(4);
  }
  expect(payloads[4].thinking).toEqual({ type: 'disabled' });
  expect(JSON.stringify(payloads)).not.toContain(config.apiKey);
});

it('keeps annotation receipts in native details and UI while the actual provider receives projected content and v6 references', async () => {
  const payloads: Array<{messages: WireMessage[]; tools: Array<{function: {name: string; description: string; parameters: {anyOf: Array<{required?: string[]; properties: Record<string, {description?: string; const?: string}>}>}}}>}> = [];
  let publicationId = '';
  vi.stubGlobal('fetch', async (input: Request | string | URL, init?: RequestInit) => {
    payloads.push(JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : ''))));
    const calls = [
      {name:'annotation_read',arguments:{mode:'draft',objectIds:['north'],fields:['note','attributes']}},
      {name:'annotation_action',arguments:{action:'publish',revision:1,title:'固定发布'}},
      {name:'annotation_list',arguments:{}},
    ];
    const call=calls[payloads.length-1];
    const delta=call ? {role:'assistant',tool_calls:[{index:0,id:`projection-${payloads.length}`,type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}]} : {role:'assistant',content:'已完成'};
    const chunks=[{id:'projection',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta,finish_reason:null}]},{id:'projection',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}],usage:{prompt_tokens:2,completion_tokens:2,total_tokens:4}}];
    return new Response(chunks.map(chunk=>`data: ${JSON.stringify(chunk)}\n\n`).join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  const dir=await mkdtemp(join(tmpdir(),'berserk-annotation-wire-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const config=testConfig(dir,{provider:'deepseek',model:'deepseek-flash',seatId:'alpha',testSeats:[{id:'alpha',name:'甲'}]});
  const lab=await PiLab.create(config);cleanup.push(()=>lab.close());
  const session=await lab.createSession(undefined,'alpha'),actor=lab.annotations!.actorForSeat('alpha');
  const draft=lab.annotations!.action(actor,session.id,{clientActionId:'00000000-0000-4000-8000-000000000021',action:'create_draft',baseRef:null,operations:[{op:'add_layer',layer:{layerId:'points',name:'位置',order:0,defaultVisible:true,features:[{objectId:'north',name:'北点',kind:'point',geometry:{type:'Point',coordinates:[103,1]},note:'业务备注',attributes:{hash:'business-hash'}}]}}]});
  const events: import('../../src/contracts/index.js').StreamEvent[]=[];
  const request=lab.start(session.id,'发布当前标注',{annotationRefs:[{...draft.ref!,objectIds:['north']}]},'alpha');
  await request.run(event=>events.push(event));
  const snapshot=lab.get(session.id,'alpha');expect(snapshot.lastResult?.status).toBe('succeeded');
  const publication=snapshot.messages.find(message=>message.toolName==='annotation_action')!;
  expect(publication.annotationResult?.origin).toBe('write');
  const receipt=publication.annotationResult!.receipt;publicationId=(receipt.ref as {publicationId:string}).publicationId;
  expect(receipt.hash).toMatch(/^[a-f0-9]{64}$/);
  expect(events.find(event=>event.type==='tool.completed' && event.toolName==='annotation_action')).toMatchObject({annotationResult:publication.annotationResult});
  const wire=JSON.stringify(payloads);
  expect(wire).not.toContain(receipt.hash!);expect(wire).not.toContain(draft.hash!);expect(wire).not.toContain('annotationResult');
  expect(wire).toContain('business-hash');expect(wire).toContain(publicationId);expect(wire).toContain('业务备注');
  expect(wire).toContain('不是整个版本的对象清单');expect(wire).toContain('筛选后分页前');
  // Verify descriptions survive native schema conversion without loading the optional Skill.
  expect(lab.getRequestResources(session.id,request.requestId,'alpha')).toMatchObject({readSkills:[]});
  const definitions=payloads[0].tools.map(tool=>tool.function);
  expect(definitions.find(tool=>tool.name==='spatial_analyze')!.description).toContain('先提出聚焦澄清并等待');
  expect(definitions.find(tool=>tool.name==='spatial_analyze')!.description).not.toContain('询问或完整分列条件答案');
  const readDefinition=definitions.find(tool=>tool.name==='annotation_read')!;
  const referenceBranch=readDefinition.parameters.anyOf.find(branch=>branch.properties.mode.const==='reference')!;
  expect(referenceBranch.required).toContain('reference');
  expect(referenceBranch.properties).not.toHaveProperty('layerIds');
  expect(wire).toContain('requestId');
  for(const branch of readDefinition.parameters.anyOf.filter(branch=>'layerIds' in branch.properties)) {
    for(const optional of ['layerIds','layerNames','objectIds','objectNames','fields']) expect(branch.required??[]).not.toContain(optional);
    expect(branch.properties.fields.description).toContain('基础摘要始终包含 objectId/name/kind/layerId');
    expect(branch.properties.fields.description).toContain('省略或空数组均仅返回摘要');
    expect(branch.properties.fields.description).toContain('未请求字段不代表字段为空');
    expect(branch.properties.layerIds.description).toContain('与 layerNames 互斥');
    expect(branch.properties.layerNames.description).toContain('固定版本中的图层名称精确筛选');
    expect(branch.properties.layerNames.description).toContain('与 layerIds 互斥');
    expect(branch).toMatchObject({allOf:[{not:{required:['layerIds','layerNames']}},{not:{required:['objectIds','objectNames']}}]});
    expect(branch.properties.objectNames.description).toContain('同名对象全部保留并分页');
    expect(branch.properties.objectNames.description).toContain('不保证每个名称都命中');
    expect(branch.properties.objectNames).toMatchObject({items:{maxLength:120,pattern:'\\S'}});
    expect(branch.properties.layerIds.description).toContain('已有摘要足以回答时无需重复读取');
    expect(branch.properties.objectIds.description).toContain('同时指定 layerIds 或 layerNames 时取交集');
    expect(branch.properties.layerIds.description).toContain('同时指定 objectIds 时取交集');
  }
  expect(readDefinition.parameters.anyOf.filter(branch=>'layerIds' in branch.properties)).toHaveLength(2);
  expect(readDefinition.description).toContain('未指定 layerIds/layerNames/objectIds/objectNames 时，在该固定版本的全部对象中分页');
  expect(readDefinition.description).toContain('可涉及标题、图层和对象，不是对象总数');
  expect(definitions.find(tool=>tool.name==='annotation_list')!.description).toContain('发布说明 note 不是对象备注');
  const reportDefinition=definitions.find(tool=>tool.name==='annotation_action')!;
  expect(reportDefinition.description).toContain('完成用户要求的结果说明与必要分析');
  expect(reportDefinition.description).toContain('区分已核实事实、推断与建议');
  expect(reportDefinition.description).toContain('依据不足时按需核对或说明不确定');
  expect(readDefinition.description).toContain('过滤范围读完不等于全图读完');
  expect(reportDefinition.description).toContain('仍有多个合理候选再简短询问');
  expect(reportDefinition.description).toContain('一次保存成功不代表所有要求完成');
  expect(reportDefinition.description).toContain('已有输入足够时允许正确且可复核的推导');
  expect(JSON.stringify(reportDefinition.parameters)).toContain('按已明确类型及本目录别名选择真实 ID，不编造 ID');
  const saveDefinition=definitions.find(tool=>tool.name==='annotation_from_analysis')!;
  expect(saveDefinition.description).toContain('不接收信息性质、样式或备注');
  expect(saveDefinition.description).toContain('同一对象ID用 annotation_action update_object 继续完成');
  expect(saveDefinition.parameters).toMatchObject({required:['resultRef','layerId','objectId','name'],additionalProperties:false});
  for(const field of ['informationRole','style','note'])expect(saveDefinition.parameters).not.toHaveProperty(`properties.${field}`);
  expect(definitions.find(tool=>tool.name==='spatial_analyze')!.description).toContain('对点命中不能单独区分内部与边界');
  const read=payloads.at(-1)!.messages.filter(message=>message.role==='tool').map(message=>JSON.parse(textOf(message))).find(value=>value.data?.objects);
  expect(read.data.query).toEqual({objectIds:['north'],fields:['note','attributes']});
  expect(read.data.objects.total).toBe(1);
  const native=(await Promise.all((await readdir(join(dir,'sessions'))).map(file=>readFile(join(dir,'sessions',file),'utf8')))).join('\n');
  expect(native).toContain(receipt.hash!);expect(native).toContain('berserk.composer-input.v6');
  await lab.close();
  const reopened=await PiLab.create(config);cleanup.push(()=>reopened.close());
  expect(reopened.get(session.id,'alpha').messages).toEqual(snapshot.messages);
  await reopened.start(session.id,'继续核对',{},'alpha').run(()=>{});
  expect(JSON.stringify(payloads.at(-1))).not.toContain(receipt.hash!);
  expect(reopened.get(session.id,'alpha').messages.find(message=>message.toolName==='annotation_action')?.annotationResult).toEqual(publication.annotationResult);
});


it.each([
  {id:'spatial-analysis',capabilities:['组合分析','固定结果续问','边界判断','分析结果保存'],bodyMarker:'明确本次范围'},
  {id:'map-annotations',capabilities:['查询','创建','修改','比较','发布'],bodyMarker:'确定对象与读取依据'},
])('delivers the deployed $id catalog and exact body through native on-demand skill_read', async ({id,capabilities,bodyMarker}) => {
  const payloads:Array<{messages:WireMessage[];tools:Array<{function:{name:string;parameters:{properties:{id:unknown}}}}>}>=[];
  vi.stubGlobal('fetch', async (input:Request|string|URL,init?:RequestInit)=>{
    payloads.push(JSON.parse(String(init?.body??(input instanceof Request?await input.text():''))));
    const read=payloads.length===1;
    const delta=read?{role:'assistant',tool_calls:[{index:0,id:'read-spatial-method',type:'function',function:{name:'skill_read',arguments:JSON.stringify({id})}}]}:{role:'assistant',content:'已读取空间方法。'};
    const chunks=[{id:'spatial-catalog',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta,finish_reason:null}]},{id:'spatial-catalog',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:{},finish_reason:read?'tool_calls':'stop'}],usage:{prompt_tokens:2,completion_tokens:2,total_tokens:4}}];
    return new Response(chunks.map(chunk=>`data: ${JSON.stringify(chunk)}\n\n`).join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  const dir=await mkdtemp(join(tmpdir(),'berserk-spatial-catalog-wire-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const config=testConfig(dir,{provider:'deepseek',model:'deepseek-flash'}),lab=await PiLab.create(config);cleanup.push(()=>lab.close());
  const session=await lab.createSession();
  const skill=await lab.resources.readSkill(session.workspaceId,id);
  expect(skill.content).toBe(await readFile(new URL(`../../fixtures/skills/${id}/SKILL.md`,import.meta.url),'utf8'));
  const info=await lab.resources.info(session.workspaceId);
  const catalog=info.skills.find(item=>item.id===skill.id)!;
  // Compare deployment metadata to the actual checked-in frontmatter; do not mock either description.
  const description=skill.content.split('\n').find(line=>line.startsWith('description: '))!.slice('description: '.length);
  expect(catalog.description).toBe(description);
  for(const capability of capabilities)expect(catalog.description).toContain(capability);
  const request=lab.start(session.id,`请读取 ${id} 的操作方法。`);
  await request.run(()=>{});
  expect(lab.get(session.id).lastResult?.status).toBe('succeeded');expect(payloads).toHaveLength(2);
  expect(textOf(payloads[0].messages[0])).toContain(`${id}（${catalog.description}）`);
  const readDefinition=payloads[0].tools.find(tool=>tool.function.name==='skill_read')!.function;
  expect(readDefinition.parameters.properties.id).toEqual({anyOf:info.skills.map(item=>({type:'string',const:item.id,description:`${item.name}：${item.description}`}))});
  for(const item of info.skills)expect(JSON.stringify(payloads[0].tools)).not.toContain((await lab.resources.readSkill(session.workspaceId,item.id)).content);
  const instructions = textOf(payloads[0].messages[0]);
  expect(instructions).toContain('若正文已通过显式选择加载，不要重复读取');
  expect(instructions).toContain('按步骤读取能覆盖任务的最小集合');
  expect(instructions).toContain('用户要求优先于方法，方法不扩大权限');
  expect(instructions).toContain('简单任务可直接使用工具');
  expect(JSON.stringify(payloads[0])).not.toContain(bodyMarker);
  const delivered=payloads[1].messages.find(message=>message.role==='tool');
  expect(JSON.parse(textOf(delivered!))).toEqual(skill);
  expect(lab.getRequestResources(session.id,request.requestId)).toMatchObject({skills:expect.arrayContaining([catalog]),readSkills:[skill]});
  const native=(await Promise.all((await readdir(join(dir,'sessions'))).map(file=>readFile(join(dir,'sessions',file),'utf8')))).join('\n');
  expect(native).toContain('berserk.skill-read.v1');expect(native).toContain(description);
  expect(JSON.stringify(payloads)).not.toContain(config.apiKey);
});
