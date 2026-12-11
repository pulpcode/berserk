import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { CapabilityService, capabilityDigest } from '../src/capabilities/service.js';
import { capabilityTools } from '../src/capabilities/catalog.js';
import { loadAgentRoles } from '../src/pi/roles.js';
import type { ExpertDraftContent, ExpertValidation } from '../src/contracts/capability-management.js';
import { CapabilityManagement } from '../src/capabilities/management.js';
import { RequestError } from '../src/contracts/errors.js';
import { loadControlledSkills } from '../src/resources/service.js';
const actor={userId:'administrator',seatId:'a'};
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanups.splice(0).reverse())await close();});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
async function setup(){
  const root=await mkdtemp(join(tmpdir(),'r2-management-security-'));const cap=await CapabilityService.open(root);
  cleanups.push(async()=>{cap.close();await rm(root,{recursive:true,force:true});});
  const skills=await loadControlledSkills(['synthesis','review']);await cap.registerBuiltins({skills,roles:await loadAgentRoles()});let authorized=true;
  const management=await CapabilityManagement.open(cap,{skills:()=>skills,tools:()=>capabilityTools,
    assertConnectorRequirements:()=>{},seats:()=>[{id:'a',name:'A'}],reauthorize:()=>{if(!authorized)throw new RequestError('FORBIDDEN','管理员已撤权。',403);}});
  return {cap,management,revoke:()=>{authorized=false;}};
}
async function draftAndValidation(env:Awaited<ReturnType<typeof setup>>, content:Partial<ExpertDraftContent> = {}){
  const detail=await env.management.create(actor,{clientActionId:randomUUID()});const id=detail.expert.expertId;
  const draft=await env.management.save(actor,id,{expectedDraftRevision:1,content:{name:'核对专家',description:'合成资料核对',instructions:'仅依据用户提供的合成事实回答。',skillIds:[],allowedTools:[],...content}});
  const validation=await env.management.validate(actor,id,{expectedDraftRevision:draft.draftRevision});return {id,draft,validation};
}
async function holdManagementQueue(env:Awaited<ReturnType<typeof setup>>){
  const entered=deferred(),release=deferred();const current=env.cap.current.bind(env.cap);
  vi.spyOn(env.cap,'current').mockImplementationOnce(async id=>{entered.resolve();await release.promise;return current(id);});
  const blocker=env.management.create(actor,{clientActionId:randomUUID(),copyFrom:{expertId:'synthesis-expert'}});
  const rejected=expect(blocker).rejects.toMatchObject({code:'FORBIDDEN'});await entered.promise;
  return {release:release.resolve,rejected};
}
test('queued trial preparation rechecks administrator before writing trial and action receipt',async()=>{
  const env=await setup();const p=await draftAndValidation(env);const queue=await holdManagementQueue(env);const actionId=randomUUID();
  const trial=env.management.prepareTrial(actor,p.id,{expectedDraftRevision:p.draft.draftRevision,validationId:p.validation.validationId,input:'合成任务',clientActionId:actionId});
  const rejection=expect(trial).rejects.toMatchObject({code:'FORBIDDEN'});env.revoke();queue.release();await queue.rejected;await rejection;
  expect((await env.management.get(p.id)).trials).toEqual([]);expect(env.cap.db.prepare('SELECT 1 FROM r2_actions WHERE action_id=?').get(actionId)).toBeUndefined();
});
test('a queued idempotent create receipt does not bypass current administrator revocation',async()=>{
  const env=await setup();const input={clientActionId:randomUUID()};const first=await env.management.create(actor,input);const queue=await holdManagementQueue(env);
  const retry=env.management.create(actor,input);const rejection=expect(retry).rejects.toMatchObject({code:'FORBIDDEN'});env.revoke();queue.release();await queue.rejected;await rejection;
  expect((await env.management.get(first.expert.expertId)).draft?.draftRevision).toBe(1);
});
test('publication rolls back pointer, release and receipt if seat range is closed during content persistence',async()=>{
  const env=await setup();const p=await draftAndValidation(env);
  const prepared=await env.management.prepareTrial(actor,p.id,{expectedDraftRevision:p.draft.draftRevision,validationId:p.validation.validationId,input:'合成任务',clientActionId:randomUUID()});
  env.management.recordTrialResult(actor,prepared.trial.trialId,{status:'succeeded',evidence:{tools:[],model:'test-only',runtime:'pi',fileEnvironmentVerified:false,success:true,summary:'确定性测试宿主提供的运行证据',unverified:[]}});
  env.management.confirmTrial(actor,prepared.trial.trialId,{approved:true,reason:'核对合成任务',clientActionId:randomUUID()});
  env.management.setPolicy(actor,p.id,{expectedRevision:0,mode:'seats',seatIds:['a'],clientActionId:randomUUID()});
  const entered=deferred(),release=deferred();const register=env.cap.registerExpert.bind(env.cap);
  vi.spyOn(env.cap,'registerExpert').mockImplementationOnce(async(...args)=>{entered.resolve();await release.promise;return register(...args);});
  const actionId=randomUUID();const result=env.management.publish(actor,p.id,{expectedDraftRevision:p.draft.draftRevision,expectedCurrentRevisionId:null,validationId:p.validation.validationId,trialId:prepared.trial.trialId,releaseNotes:'首版',acceptedRiskCodes:[],clientActionId:actionId});
  const rejection=expect(result).rejects.toMatchObject({code:'CAPABILITY_CONFLICT'});await entered.promise;
  env.management.setPolicy(actor,p.id,{expectedRevision:1,mode:'seats',seatIds:[],clientActionId:randomUUID()});release.resolve();await rejection;
  expect((await env.management.get(p.id)).publications).toEqual([]);await expect(env.cap.current(p.id)).rejects.toMatchObject({code:'EXPERT_NOT_FOUND'});
  expect(env.cap.db.prepare('SELECT 1 FROM r2_actions WHERE action_id=?').get(actionId)).toBeUndefined();
});

test('an existing R1 store with no sessions still requires explicit migration before schema upgrade',async()=>{
  const root=await mkdtemp(join(tmpdir(),'r2-existing-r1-empty-'));const cap=await CapabilityService.open(root);
  const skills=await loadControlledSkills(['synthesis','review']);await cap.registerBuiltins({skills,roles:[]});cap.setAccess('previous-account','synthesis-expert',false);cap.close();
  const reopened=await CapabilityService.open(root);cleanups.push(async()=>{reopened.close();await rm(root,{recursive:true,force:true});});
  expect(reopened.createdNew).toBe(false);expect(reopened.db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  await expect(CapabilityManagement.open(reopened,{skills:()=>skills,tools:()=>[],seats:()=>[]})).rejects.toMatchObject({code:'CAPABILITY_R2_MIGRATION_REQUIRED'});
  expect(reopened.db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  expect(reopened.db.prepare('SELECT allowed FROM access_rules WHERE principal_id=?').get('previous-account')?.allowed).toBe(0);
  expect(reopened.db.prepare("SELECT 1 FROM sqlite_master WHERE name='r2_experts'").get()).toBeUndefined();
});


test('delegated-only tools and connector actions are blocked; dual-mode use requires explicit warnings', async () => {
  const env = await setup();
  const catalogToolIds = env.management.catalog(actor).tools.map(tool => tool.id);
  for (const internal of ['confirmation_demo', 'capability_authoring_catalog', 'capability_authoring_save']) {
    expect(catalogToolIds).not.toContain(internal);
  }
  const blocked = ['ask_user','instructions_update','file_output','subagent_artifact_promote','work_item_action','handoff_import_file',
    'simulation_command_send','annotation_from_source','annotation_action','annotation_from_analysis'];
  const config = {
    allowedTools: [...blocked,'subagent','read','bash'],
    connectorRequirements: [{connectorId:'example',actions:[{name:'view',contractDigest:'a'.repeat(64)}]}],
  };
  const child = await draftAndValidation(env, {...config, modes:['delegated']});
  const dual = await draftAndValidation(env, {...config, modes:['interactive','delegated']});
  expect(child.validation.valid).toBe(false);
  expect(dual.validation.valid).toBe(true);
  for (const validation of [child.validation, dual.validation]) {
    const severity = validation === dual.validation ? 'warning' : 'error';
    const issues = validation.issues;
    for (const tool of blocked) expect(issues).toContainEqual(expect.objectContaining({code:`DELEGATION_TOOL:${tool}`,severity}));
    expect(issues).toContainEqual(expect.objectContaining({code:'DELEGATION_CONNECTOR',severity}));
    expect(issues).toContainEqual(expect.objectContaining({code:'DELEGATION_DEPTH',severity:'warning'}));
  }
  const nonCatalogChild = await draftAndValidation(env, {allowedTools:['confirmation_demo','capability_authoring_save'], modes:['delegated']});
  expect(nonCatalogChild.validation.valid).toBe(false);
  expect(nonCatalogChild.validation.issues).toContainEqual(expect.objectContaining({code:'TOOL_UNKNOWN',severity:'error'}));
  expect(nonCatalogChild.validation.issues).toContainEqual(expect.objectContaining({code:'DELEGATION_TOOL:confirmation_demo',severity:'error'}));
  expect(nonCatalogChild.validation.issues).toContainEqual(expect.objectContaining({code:'DELEGATION_TOOL:capability_authoring_save',severity:'error'}));
  const delegatedTeam = await draftAndValidation(env, {allowedTools:['subagent'], modes:['delegated'], delegateExperts:[{expertId:'role-reviewer'}]});
  expect(delegatedTeam.validation.valid).toBe(false);
  expect(delegatedTeam.validation.issues).toContainEqual(expect.objectContaining({code:'DELEGATION_INTERACTIVE_REQUIRED',severity:'error'}));
  const cleanChild = await draftAndValidation(env, {allowedTools:['read','subagent_artifact_save'], modes:['delegated']});
  expect(cleanChild.validation.valid).toBe(true);
  const copiedGeneral = await env.management.create(actor, {clientActionId: randomUUID(), copyFrom: {expertId: 'axon-general'}});
  expect(copiedGeneral.draft?.content.allowedTools).not.toContain('subagent_artifact_save');
  expect(copiedGeneral.draft?.content.allowedTools).toContain('subagent_artifact_promote');
  await expect(env.management.prepareTrial(actor, cleanChild.id, {
    expectedDraftRevision: cleanChild.draft.draftRevision, validationId: cleanChild.validation.validationId, input: '合成任务', clientActionId: randomUUID(),
  })).rejects.toMatchObject({code:'CAPABILITY_CONFLICT'});
  for (const maxTurns of [0, 51, 1.5]) {
    await expect(env.management.save(actor,dual.id,{expectedDraftRevision:2,content:{...dual.draft.content,maxTurns}}))
      .rejects.toMatchObject({code:'INVALID_INPUT'});
  }
  const tooManyDelegates = Array.from({length: 33}, (_, index) => ({expertId: `role-extra-${index}`}));
  await expect(env.management.save(actor,dual.id,{expectedDraftRevision:2,content:{...dual.draft.content,delegateExperts:tooManyDelegates}}))
    .rejects.toMatchObject({code:'INVALID_INPUT'});
});

function publicationInput(validation: ExpertValidation, current: string | null = null) {
  return {expectedDraftRevision:validation.draftRevision,expectedCurrentRevisionId:current,validationId:validation.validationId,
    releaseNotes:'发布复核版本',acceptedRiskCodes:validation.issues.filter(issue=>issue.severity==='warning').map(issue=>issue.code),
    clientActionId:randomUUID()};
}

test('only published delegated targets can be bound and validation stays tied to the chosen revision', async () => {
  const env = await setup();
  const child = await draftAndValidation(env,{modes:['delegated'],maxTurns:1,allowedTools:['subagent_artifact_save']});
  const parent = await draftAndValidation(env,{delegateExperts:[{expertId:child.id}]});
  expect(parent.validation.issues.map(i=>i.code)).toContain('DELEGATION_TOOL_REQUIRED');
  expect(parent.validation.issues.map(i=>i.code)).toContain('DELEGATE_UNAVAILABLE');
  const m = env.management;
  const invalidDraft = await m.save(actor,parent.id,{expectedDraftRevision:2,content:{
    ...parent.draft.content,allowedTools:['subagent'],delegateExperts:[{expertId:parent.id},{expertId:'synthesis-expert'},{expertId:'missing-role'}],
  }});
  const invalid = await m.validate(actor,parent.id,{expectedDraftRevision:invalidDraft.draftRevision});
  expect(invalid.issues.map(i=>i.code)).toEqual(['DELEGATION_SELF','DELEGATE_UNAVAILABLE','DELEGATE_UNAVAILABLE']);
  for (const id of [child.id,parent.id]) m.setPolicy(actor,id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
  const childFirst = await m.publish(actor,child.id,publicationInput(child.validation));
  expect(await env.cap.current(child.id)).toMatchObject({selectable:false,modes:['delegated'],maxTurns:1,schemaVersion:3,allowedTools:['subagent_artifact_save']});
  const team = await m.save(actor,parent.id,{expectedDraftRevision:invalidDraft.draftRevision,
    content:{...parent.draft.content,allowedTools:['subagent']}});
  const reviewed = await m.validate(actor,parent.id,{expectedDraftRevision:team.draftRevision});
  const explicit = {expertId:child.id,revisionId:childFirst.revisionId};
  expect(reviewed.delegateExperts).toEqual([explicit]);
  const childEdit = await m.save(actor,child.id,{expectedDraftRevision:child.draft.draftRevision,content:{...child.draft.content,maxTurns:50}});
  const childReview = await m.validate(actor,child.id,{expectedDraftRevision:childEdit.draftRevision});
  const childSecond = await m.publish(actor,child.id,publicationInput(childReview,childFirst.revisionId));
  await expect(m.publish(actor,parent.id,publicationInput(reviewed))).rejects.toMatchObject({code:'CAPABILITY_CONFLICT'});
  const pinnedDraft = await m.save(actor,parent.id,{expectedDraftRevision:team.draftRevision,content:{...team.content,delegateExperts:[explicit]}});
  const pins = await m.validate(actor,parent.id,{expectedDraftRevision:pinnedDraft.draftRevision});
  const pub = await m.publish(actor,parent.id,publicationInput(pins));
  expect((await env.cap.resolve(pub)).delegateExperts).toEqual([explicit]);
  expect((await m.impact(child.id)).dependentExperts).toBe(1);
  await m.setLifecycle(actor,child.id,{action:'disable',expectedCurrentRevisionId:childSecond.revisionId,expectedStateRevision:0,reason:'维护',clientActionId:randomUUID()});
  expect((await m.impact(child.id)).dependentExperts).toBe(1);
  await m.setLifecycle(actor,child.id,{action:'enable',expectedCurrentRevisionId:childSecond.revisionId,expectedStateRevision:1,reason:'恢复',clientActionId:randomUUID()});
  env.cap.setState(explicit,'banned');
  expect((await m.impact(child.id)).dependentExperts).toBe(1);
  env.cap.setState(explicit,'enabled');
  const restored = await m.restore(actor,parent.id,{revisionId:pub.revisionId,expectedDraftRevision:pinnedDraft.draftRevision,clientActionId:randomUUID()});
  expect(restored.content.delegateExperts).toEqual([explicit]);
  const empty = await m.save(actor,parent.id,{expectedDraftRevision:restored.draftRevision,content:{...restored.content,delegateExperts:[]}});
  const emptyReview = await m.validate(actor,parent.id,{expectedDraftRevision:empty.draftRevision});
  await m.publish(actor,parent.id,publicationInput(emptyReview,pub.revisionId));
  expect((await m.impact(child.id)).dependentExperts).toBe(0);
  await m.setLifecycle(actor,child.id,{action:'archive',expectedCurrentRevisionId:childSecond.revisionId,expectedStateRevision:2,reason:'替换版本',clientActionId:randomUUID()});
  const historicalPin = await m.restore(actor,parent.id,{revisionId:pub.revisionId,expectedDraftRevision:empty.draftRevision,clientActionId:randomUUID()});
  expect((await m.validate(actor,parent.id,{expectedDraftRevision:historicalPin.draftRevision})).valid).toBe(false);
});

test('role seat policies keep builtins read-only, while a ban during parent publication rolls back all publication metadata', async () => {
  const env = await setup();
  const role = await env.cap.current('role-reviewer');
  const m = env.management, id = role.expertId;
  m.setPolicy(actor,id,{expectedRevision:0,mode:'seats',seatIds:['a'],clientActionId:randomUUID()});
  expect(await m.get(id)).toMatchObject({expert:{source:'builtin',policy:{mode:'seats'}},draft:null});
  expect(env.cap.availability(role,'user','b').available).toBe(false);
  const copy = await m.create(actor,{copyFrom:{expertId:id},clientActionId:randomUUID()});
  expect(copy.draft!.content.modes).toEqual(['delegated']);
  await expect(m.save(actor,id,{expectedDraftRevision:0,content:copy.draft!.content})).rejects.toMatchObject({code:'BUILTIN_READ_ONLY'});
  const parent = await draftAndValidation(env,{allowedTools:['subagent'],delegateExperts:[{expertId:id}]});
  m.setPolicy(actor,parent.id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
  const register = env.cap.registerExpert.bind(env.cap);
  vi.spyOn(env.cap,'registerExpert').mockImplementationOnce(async (definition,commit)=>{
    env.cap.setState({expertId:id,revisionId:role.revisionId},'banned');
    return register(definition,commit);
  });
  const input = publicationInput(parent.validation);
  await expect(m.publish(actor,parent.id,input)).rejects.toMatchObject({code:'CAPABILITY_CONFLICT'});
  expect((await m.get(parent.id)).publications).toEqual([]);
  expect(env.cap.db.prepare('SELECT 1 FROM experts WHERE expert_id=?').get(parent.id)).toBeUndefined();
  expect(env.cap.db.prepare('SELECT 1 FROM r2_actions WHERE action_id=?').get(input.clientActionId)).toBeUndefined();
});


test('legacy interactive validations remain usable and defaults reject a later delegated-only release', async () => {
  const env = await setup();
  const main = await draftAndValidation(env,{allowedTools:['subagent']});
  expect(main.validation.policyDigest).toBe(capabilityDigest([{id:'subagent',name:'只读专家委派',group:'read'}]));
  const m = env.management;
  m.setPolicy(actor,main.id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
  const first = await m.publish(actor,main.id,publicationInput(main.validation));
  expect((await env.cap.resolve(first)).schemaVersion).toBe(1);
  await m.saveDefault(actor,{kind:'seat',id:'a'},{expectedRevision:0,choice:{mode:'expert',expertId:main.id},clientActionId:randomUUID()});
  const draft = await m.save(actor,main.id,{expectedDraftRevision:main.draft.draftRevision,content:{
    ...main.draft.content,allowedTools:['read'],modes:['delegated'],
  }});
  const validation = await m.validate(actor,main.id,{expectedDraftRevision:draft.draftRevision});
  await m.publish(actor,main.id,publicationInput(validation,first.revisionId));
  await expect(m.resolveDefault({seatId:'a'})).rejects.toMatchObject({code:'EXPERT_DEFAULT_UNAVAILABLE'});
  expect((await env.cap.resolve(first)).modes).toEqual(['interactive']);
});
