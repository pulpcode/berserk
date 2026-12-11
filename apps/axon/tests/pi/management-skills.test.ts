import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../../src/access/database.js';
import { AccessStore } from '../../src/access/store.js';
import { migrateAdministratorAccounts } from '../../src/access/administrator-schema.js';
import { SystemRoles } from '../../src/access/system-roles.js';
import { SessionService } from '../../src/session/session-service.js';
import { createApp } from '../../src/server/app.js';
import { loadManagementSkills } from '../../src/authoring/management-skills.js';
import { COMPOSER_INPUT_V8, decodeComposerInput, recordedComposerText, validSkill } from '../../src/pi/composer-input.js';
import { decodeResourceRecord } from '../../src/pi/history-evidence.js';
import type { AuthSession } from '../../src/contracts/access.js';
import type { SkillFile, WorkspaceResources } from '../../src/contracts/index.js';
import { fakeRuntime, testConfig, type Reply } from './fake-runtime.js';
import type { Context } from '@earendil-works/pi-ai';
const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const content={name:'管理方法专家',description:'整理明确资料',instructions:'保留未知项。',skillIds:[],allowedTools:[]};
async function setup(reply:(context:Context,index:number)=>Reply=()=>({text:'已读取实际方法。'}), executionMode?: 'trial'){
 const data=await mkdtemp(join(tmpdir(),'axon-management-skills-'));cleanup.push(()=>rm(data,{recursive:true,force:true}));
 const db=await openDatabase(data),access=new AccessStore(db);
 await access.saveAccount({username:'business',displayName:'业务席',seatId:'business',seatName:'业务席',password:'test-password-123',createPublicTask:true,manageModelSettings:false});migrateAdministratorAccounts(db);
 const adminId=await access.saveAdministratorAccount({username:'admin',displayName:'管理员',password:'test-password-123'}),otherId=await access.saveAdministratorAccount({username:'other',displayName:'其他管理员',password:'test-password-123'});db.close();
 const config=testConfig(data,{auth:{secret:'test-only-signing-secret-at-least-32-characters',sessionMs:28800000}}),fake=await fakeRuntime(config,reply),lab=await SessionService.create(config,fake.runtime,undefined,{executionMode}),app=await createApp(lab);cleanup.push(()=>app.close());
 const own=lab.access!.workspaceIdentity(adminId)!,business=lab.access!.identityForSeat('business')!,other=lab.access!.workspaceIdentity(otherId)!;
 const make=async(identity:typeof own)=>{const task=lab.access!.create(identity,{title:'私有空间',goal:'',visibility:'private',clientActionId:randomUUID()});const workspace=await lab.workspaces.create('私有空间',task.id,identity.seatId);return {workspace,session:await lab.createSession(workspace.id,identity.seatId,undefined,undefined,undefined,{userId:identity.userId})};};
 const primary=await make(own),regular=await make(business),foreign=await make(other);
 const login=async(username:string)=>{const first=await app.inject('/api/auth/session'),anonymous=first.json<AuthSession>();const response=await app.inject({method:'POST',url:'/api/auth/login',headers:{cookie:first.cookies.map(c=>`${c.name}=${c.value}`).join('; '),origin:'http://localhost:4310','x-csrf-token':anonymous.csrf!},payload:{username,password:'test-password-123'}});expect(response.statusCode,response.body).toBe(200);const auth=response.json<AuthSession>();return {cookie:response.cookies.map(c=>`${c.name}=${c.value}`).join('; '),origin:'http://localhost:4310','x-csrf-token':auth.csrf!,'x-axon-view':auth.viewId!};};
 return {lab,app,fake,adminId,own,business,primary,regular,foreign,login};
}

test('registered method metadata/detail is real, admin-only and own-personal scoped, with zero model/asset writes',async()=>{
 const state=await setup(),admin=await state.login('admin'),business=await state.login('business'),before=state.lab.skills.list().length;
 const response=await state.app.inject({url:'/api/admin/capabilities/authoring-skills',headers:admin});expect(response.statusCode,response.body).toBe(200);const methods=response.json<SkillFile[]>();
 expect(methods.map(s=>s.id)).toEqual(['expert-manager','skill-creator']);expect(methods.every(s=>!('content' in s))).toBe(true);
 for(const method of methods){const r=await state.app.inject({url:'/api/admin/capabilities/authoring-skills/'+method.id,headers:admin});expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({...method,content:expect.stringContaining(`name: ${method.id}`)});}
 const own=(await state.app.inject({url:`/api/workspaces/${state.primary.workspace.id}/resources`,headers:admin})).json<WorkspaceResources>();expect(own.skills.filter(s=>methods.some(m=>m.id===s.id))).toEqual(methods);
 const regular=(await state.app.inject({url:`/api/workspaces/${state.regular.workspace.id}/resources`,headers:business})).json<WorkspaceResources>();expect(regular.skills.some(s=>methods.some(m=>m.id===s.id))).toBe(false);
 expect((await state.app.inject({url:'/api/admin/capabilities/authoring-skills',headers:business})).statusCode).toBe(403);
 expect((await state.app.inject({url:`/api/workspaces/${state.foreign.workspace.id}/skills/expert-manager`,headers:admin})).statusCode).toBe(404);
 expect((await state.app.inject({url:`/api/workspaces/${state.regular.workspace.id}/skills/expert-manager`,headers:business})).statusCode).toBe(403);
 expect(state.fake.calls).toHaveLength(0);expect(state.lab.skills.list()).toHaveLength(before);
});

test('explicit method delivers exact Skill body once, original confirmation saves, native v8 reopens and next turn retains management tools',async()=>{
 const state=await setup((context,index)=>{
  if(index===0)return {tools:[{name:'capability_authoring_propose',arguments:{kind:'expert',content,summary:'创建明确专家'}}]};
  if(index===1){const r=context.messages.find(m=>m.role==='toolResult'&&m.toolName==='capability_authoring_propose');if(r?.role!=='toolResult')throw Error('proposal missing');return {tools:[{name:'capability_authoring_save',arguments:{proposalId:JSON.parse(r.content.filter(c=>c.type==='text').map(c=>c.text).join('')).proposalId}}]};}
  return {text:'保存结果已核对。'};
 });
 const method=(await loadManagementSkills(['expert-manager']))[0],request=state.lab.start(state.primary.session.id,'整理为专家草稿',{skill:{id:method.id,hash:method.hash}},state.own.seatId,undefined,state.adminId);
 await request.run(event=>{if(event.type==='interaction.updated'&&event.interaction.kind==='confirmation'&&event.interaction.status==='pending')state.lab.respondInteraction(state.primary.session.id,event.interaction.interactionId,{requestId:request.requestId,kind:'confirmation',decision:'approve'},state.own.seatId);});
 const snapshot=state.lab.get(state.primary.session.id,state.own.seatId);expect(snapshot.lastResult?.status).toBe('succeeded');expect(snapshot.messages.find(m=>m.role==='user')?.selections?.skill).toEqual(method);expect(snapshot.interactions?.[0]).toMatchObject({status:'approved',execution:'succeeded'});
 const first=state.fake.calls[0].context;expect(first.tools?.map(t=>t.name)).toContain('capability_authoring_save');expect(first.tools?.map(t=>t.name)).toContain('skill_read');expect(first.tools?.map(t=>t.name)).not.toContain('capability_authoring_method');
 const delivered=first.messages.map(m=>typeof m.content==='string'?m.content:m.content.filter(block=>block.type==='text').map(block=>block.text).join('')).join('\n');expect(delivered.split(JSON.stringify(method)).length-1).toBe(1);
 const saved=await state.lab.readSavedSession(state.primary.session.id,state.own.seatId);expect(saved.messages.find(m=>m.role==='user')?.selections?.skill).toEqual(method);expect(state.lab.getRequestResources(state.primary.session.id,request.requestId,state.own.seatId)).toMatchObject({schemaVersion:3});
 const next=state.lab.start(state.primary.session.id,'你好',{},state.own.seatId,undefined,state.adminId);await next.run(()=>{});expect(state.fake.calls.at(-1)?.context.tools?.some(t=>t.name.startsWith('capability_authoring_'))).toBe(true);
},30000);

test('stale hashes, conflicting selections, ordinary users and role revocation never acquire management tools',async()=>{
 const state=await setup(),method=(await loadManagementSkills(['skill-creator']))[0];
 expect(()=>state.lab.start(state.primary.session.id,'需求',{skill:{id:method.id,hash:method.hash},authoring:{kind:'expert'}},state.own.seatId,undefined,state.adminId)).toThrow(/不匹配/);
 expect(()=>state.lab.start(state.primary.session.id,'需求',{skill:{id:'review',hash:method.hash},authoring:{kind:'skill'}},state.own.seatId,undefined,state.adminId)).toThrow(/不匹配/);
 expect(()=>state.lab.start(state.regular.session.id,'需求',{skill:{id:method.id,hash:method.hash}},state.business.seatId,undefined,state.business.userId)).toThrow(/仅限/);
 const stale=state.lab.start(state.primary.session.id,'需求',{skill:{id:method.id,hash:'0'.repeat(64)}},state.own.seatId,undefined,state.adminId);await stale.run(()=>{});expect(state.lab.get(state.primary.session.id,state.own.seatId).lastResult).toMatchObject({status:'failed'});expect(state.fake.calls).toHaveLength(0);
 new SystemRoles(state.lab.access!.db).revoke('admin');expect(()=>state.lab.start(state.primary.session.id,'需求',{skill:{id:method.id,hash:method.hash}},state.own.seatId,undefined,state.adminId)).toThrow();
});

test('a same-name uploaded package is still an ordinary skill',async()=>{
 const state=await setup(),actor={userId:state.adminId,assertAdministrator:()=>new SystemRoles(state.lab.access!.db).requireAdministrator(state.adminId)};
 const item=await state.lab.skills.create(actor,{clientActionId:randomUUID(),files:[{path:'SKILL.md',contentBase64:Buffer.from('---\nname: expert-manager\ndescription: 同名普通方法\n---\n只回答摘要。\n').toString('base64')}]});
 await state.lab.skills.setPolicy(actor,item.skill.skillId,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});const publication=await state.lab.skills.publish(actor,item.skill.skillId,{expectedDraftRevision:1,expectedCurrentRevisionId:null,releaseNotes:'同名普通方法夹具',clientActionId:randomUUID()});
 const file=await state.lab.resources.readSkill(state.regular.workspace.id,publication.skillId,state.business.seatId,state.business.userId),request=state.lab.start(state.regular.session.id,'按选择的方法回答',{skill:{id:file.id,hash:file.hash,revisionId:file.revisionId,packageDigest:file.packageDigest}},state.business.seatId,undefined,state.business.userId);await request.run(()=>{});
 expect(state.fake.calls).toHaveLength(1);expect(state.fake.calls[0].context.tools?.some(t=>t.name.startsWith('capability_authoring_'))).toBe(false);
},30000);

test('new management native versions do not widen legacy v1-v7 or resource schemas',async()=>{
 const method=(await loadManagementSkills(['expert-manager']))[0],workspaceId=randomUUID(),sessionId=randomUUID(),requestId=randomUUID(),record={workspaceId,sessionId,requestId,skill:method};
 expect(validSkill(method,true)).toBe(false);expect(decodeComposerInput(record,workspaceId,sessionId,COMPOSER_INPUT_V8)).toEqual(record);expect(recordedComposerText(record,COMPOSER_INPUT_V8)).toContain('expert-manager');expect(()=>decodeComposerInput(record,workspaceId,sessionId)).toThrow();
 const instructions=[{fileId:'common',name:'通用',content:'',hash:null,editable:false},{fileId:'workspace',name:'项目',content:'',hash:null,editable:true}],{content:body,...info}=method;void body;
 const resource={schemaVersion:3,status:'available',requestId,workspaceId,instructions,skills:[info],readSkills:[],editableFileIds:['workspace']};expect(decodeResourceRecord(resource,workspaceId)).toMatchObject({schemaVersion:3});expect(()=>decodeResourceRecord({...resource,schemaVersion:2},workspaceId)).toThrow();expect(()=>decodeResourceRecord(resource,workspaceId,true)).toThrow();
});

test('business administrator scope follows task ownership, archival and the bound expert', async () => {
 const state = await setup();
 const {lab, business, regular} = state;
 new SystemRoles(lab.access!.db).grant('business');
 const headers = await state.login('business');
 const list = await state.app.inject({url:'/api/admin/capabilities/authoring-skills',headers});
 expect(list.statusCode).toBe(200);
 const builtin = lab.skills.list().find(skill => skill.system)!;
 const revision = await state.app.inject({url:`/api/admin/capabilities/skills/${builtin.skillId}/revisions/${builtin.revisionId}`,headers});
 expect(revision.statusCode,revision.body).toBe(200);
 const privateResources = await state.app.inject({url:`/api/workspaces/${regular.workspace.id}/resources`,headers});
 expect(privateResources.json<WorkspaceResources>().skills.map(s => s.id)).toContain('expert-manager');
 const task = lab.access!.create(business,{title:'公共任务',goal:'汇总任务资料',visibility:'public',clientActionId:randomUUID()});
 const workspace = await lab.workspaces.create(task.title,task.id,business.seatId);
 const session = await lab.createSession(workspace.id,business.seatId,undefined,undefined,undefined,{userId:business.userId});
 const resources = await state.app.inject({url:`/api/workspaces/${workspace.id}/resources`,headers});
 expect(resources.json<WorkspaceResources>().skills.map(s => s.id)).not.toContain('expert-manager');
 expect((await state.app.inject({url:`/api/workspaces/${workspace.id}/skills/expert-manager`,headers})).statusCode).toBe(403);
 const denied = (id:string) => expect(() => lab.start(id,'创建专家',{authoring:{kind:'expert'}},business.seatId,undefined,business.userId)).toThrow(expect.objectContaining({statusCode:403}));
 denied(session.id);
 await lab.start(session.id,'创建专家',{},business.seatId,undefined,business.userId).run();
 expect(state.fake.calls.at(-1)?.context.tools?.map(t => t.name)).not.toContain('capability_authoring_save');
 const expert = await lab.capabilities.registerExpert({expertId:'scope-inspector',name:'受限专家',description:'读取资料',instructions:'只读',
   releaseVersion:'1',system:false,selectable:true,modes:['interactive'],allowedTools:['skill_read'],skills:[]});
 const restricted = await lab.createSession(regular.workspace.id,business.seatId,undefined,undefined,undefined,{
   userId:business.userId,expertRef:{expertId:expert.expertId,revisionId:expert.revisionId},expectedDigest:expert.digest,clientActionId:randomUUID()});
 denied(restricted.id);
 await lab.start(restricted.id,'创建专家',{},business.seatId,undefined,business.userId).run();
 expect(state.fake.calls.at(-1)?.context.systemPrompt).not.toContain('expert-manager');
 const linked = vi.spyOn(lab.collaboration!,'workIdForSession').mockReturnValueOnce(undefined).mockReturnValueOnce('linked-work');
 denied(regular.session.id);
 linked.mockRestore();
 const method = (await loadManagementSkills(['expert-manager']))[0];
 expect(() => lab.start(regular.session.id,'创建专家',{skill:{id:method.id,hash:method.hash}},business.seatId,
   {background:true,jobId:randomUUID(),requestId:randomUUID()},business.userId)).toThrow(expect.objectContaining({statusCode:403}));
 const privateTask = lab.access!.get(regular.workspace.taskSpaceId!,business.seatId);
 lab.access!.update(business,privateTask.id,privateTask.revision,{state:'archived'});
 denied(regular.session.id);
});

test('administrator revocation while loading management methods blocks model admission', async () => {
 const {lab,own,primary,adminId,fake} = await setup();
 const roles = new SystemRoles(lab.access!.db);
 const original = lab.managementSkills.bind(lab);
 vi.spyOn(lab,'managementSkills').mockImplementationOnce(async (...args) => {
   const methods = await original(...args);
   roles.revoke('admin');
   return methods;
 });
 const turn = lab.start(primary.session.id,'协助起草',{},own.seatId,undefined,adminId);
 await turn.run();
 expect(fake.calls).toHaveLength(0);
});

test('business administrator revoked before native skill_read cannot read the method body', async () => {
 const state = await setup(() => {
   new SystemRoles(state.lab.access!.db).revoke('business');
   return {tools:[{name:'skill_read',arguments:{id:'expert-manager'}}]};
 });
 const {lab,business,regular} = state;
 new SystemRoles(lab.access!.db).grant('business');
 const turn = lab.start(regular.session.id,'查询方法',{},business.seatId,undefined,business.userId);
 await turn.run();
 expect(lab.getRequestResources(regular.session.id,turn.requestId,business.seatId)).toMatchObject({readSkills:[]});
 expect(lab.get(regular.session.id,business.seatId).lastResult?.status).toBe('failed');
});

test('child receives the ordinary snapshot and its unchanged history remains replayable', async () => {
 const state = await setup((ctx,index) => {
   if (!index) return {tools:[{name:'subagent',arguments:{agent:'analyst',task:'读取管理方法',skillId:'expert-manager'}}]};
   if (index === 1) return {tools:[{name:'subagent',arguments:{agent:'analyst',task:'核实资料'}}]};
   return {text:ctx.systemPrompt?.includes('你是子 Agent') ? '已核实。' : '核实完毕。'};
 });
 const {lab,own,adminId,primary} = state;
 const turn = lab.start(primary.session.id,'委派分析员核实资料',{},own.seatId,undefined,adminId);
 await turn.run();
 const child = state.fake.calls.find(c => c.context.systemPrompt?.includes('你是子 Agent'));
 expect(child).toBeDefined();
 expect(child!.context.systemPrompt).not.toContain('expert-manager');
 expect(child!.context.tools?.map(t => t.name)).not.toContain('capability_authoring_catalog');
 const history = await lab.readSavedSession(primary.session.id,own.seatId);
 expect(history.messages.find(m => m.toolName === 'subagent' && m.isError)?.text).toContain('仅限前台通用助手');
 expect(history.subagents).toHaveLength(1);
 expect(history.subagents?.[0]).toMatchObject({status:'succeeded'});
 expect(history.recoveryWarning).toBeUndefined();
});

test('preprocessing refuses management resources or tools before creating service state', async () => {
 const {lab} = await setup();
 const jobId = randomUUID();
 const props = {jobId, sessionId:randomUUID(), requestId:randomUUID(), text:'汇总资料',
   directory:join(lab.config.dataDir,'background','jobs',jobId),roles:[],tools:[],files:[],publish:async()=>{throw Error('unused');}};
 const resources = {workspaceId:jobId,instructions:[],sources:[],skills:await loadManagementSkills()};
 await expect(lab.startPreprocess({...props,resources})).rejects.toMatchObject({statusCode:403});
 await expect(lab.startPreprocess({...props,resources:{...resources,skills:[]},tools:['capability_authoring_catalog']})).rejects.toMatchObject({statusCode:403});
});

test('isolated trial with an otherwise eligible administrator never acquires management tools', async () => {
 const {lab,primary,own,adminId,fake} = await setup(undefined,'trial');
 expect(() => lab.start(primary.session.id,'管理方法',{authoring:{kind:'skill'}},own.seatId,undefined,adminId)).toThrow(expect.objectContaining({statusCode:403}));
 const turn = lab.start(primary.session.id,'查看现有能力',{},own.seatId,undefined,adminId);
 await turn.run();
 expect(fake.calls).toHaveLength(1);
 expect(fake.calls[0].context.tools?.map(t => t.name)).not.toContain('capability_authoring_catalog');
 expect(fake.calls[0].context.systemPrompt).not.toContain('expert-manager');
});

test('revocation after real approval blocks saving at the transaction guard', async () => {
 const state = await setup((context,index) => {
   if (index === 0) return {tools:[{name:'capability_authoring_propose',arguments:{kind:'expert',content,summary:'保存事务检查'}}]};
   if (index === 1) {
     const proposal = context.messages.find(m => m.role === 'toolResult' && m.toolName === 'capability_authoring_propose');
     if (proposal?.role !== 'toolResult' || proposal.content[0].type !== 'text') throw Error('missing proposal');
     return {tools:[{name:'capability_authoring_save',arguments:{proposalId:JSON.parse(proposal.content[0].text).proposalId}}]};
   }
   return {text:'结束'};
 });
 const {lab,business,regular} = state;
 const roles = new SystemRoles(lab.access!.db); roles.grant('business');
 const management = lab.management!, save = management.saveAuthoring.bind(management);
 let approved = false;
 const before = (await management.list()).length;
 vi.spyOn(management,'saveAuthoring').mockImplementation(async (actor,proposal,grant) =>
   save(actor,proposal,{...grant,assertAuthorized:() => {
     expect(approved).toBe(true);
     roles.revoke('business');
     grant.assertAuthorized!();
   }}));
 const turn = lab.start(regular.session.id,'起草专家',{},business.seatId,undefined,business.userId);
 await turn.run(event => {
   if (event.type !== 'interaction.updated' || event.interaction.status !== 'pending' || event.interaction.kind !== 'confirmation') return;
   const response = lab.respondInteraction(regular.session.id,event.interaction.interactionId,{requestId:turn.requestId,kind:'confirmation',decision:'approve'},business.seatId);
   approved = response.status === 'approved';
 });
 expect(approved).toBe(true);
 expect(management.saveAuthoring).toHaveBeenCalledOnce();
 expect((await management.list()).length).toBe(before);
 expect(lab.get(regular.session.id,business.seatId).messages.some(m => m.toolDetails?.authoringReceipt)).toBe(false);
});

test('eligible requests fit exactly 256 native skills and reject overflow before recording resources', async () => {
 const {lab,adminId,own,primary,fake} = await setup();
 let count = 254;
 const snapshot = lab.resources.snapshot.bind(lab.resources);
 vi.spyOn(lab.resources,'snapshot').mockImplementation(async (...args) => {
   const value = await snapshot(...args);
   value.skills = Array.from({length:count}, (_,i) => {
     const id = 'method-' + i;
     return {schemaVersion:2, id, name:id, description:'方法', version:'1', hash:'a'.repeat(64),
       revisionId:'rev', packageDigest:'b'.repeat(64), resourceRoot:`/skills/${id}/rev/${id}`, content:''};
   });
   return value;
 });
 const start = () => lab.start(primary.session.id,'整理资料',{},own.seatId,undefined,adminId);
 const full = start();
 await full.run();
 const fullResources = lab.getRequestResources(primary.session.id,full.requestId,own.seatId);
 expect(fullResources.status === 'available' && fullResources.skills.length).toBe(256);
 count++;
 const overflow = start();
 await overflow.run();
 expect(fake.calls).toHaveLength(1);
 expect(lab.getRequestResources(primary.session.id,overflow.requestId,own.seatId).status).toBe('unavailable');
 const history = await lab.readSavedSession(primary.session.id,own.seatId);
 expect(history.lastResult).toMatchObject({status:'failed', message:expect.stringContaining('256')});
 expect(history.recoveryWarning).toBeUndefined();
});
