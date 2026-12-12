import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AuthoringProposal, AuthoringReceipt } from '../../src/contracts/authoring.js';
import type { ConfirmationInteraction } from '../../src/contracts/interactions.js';
import { capabilityDigest } from '../../src/capabilities/service.js';
import { authoringReceipt, proposalDigest } from '../../src/authoring/integrity.js';
import { COMMAND_POLICY, INTERACTION_REQUESTED, INTERACTION_RESOLVED, interactionHistory } from '../../src/pi/interactions.js';
import { EXECUTION_MANIFEST, EXPERT_BINDING } from '../../src/pi/capability-history.js';
import { validateHistoryEvidence } from '../../src/pi/history-evidence.js';
import { RESOURCE_ENTRY } from '../../src/pi/resource-tools.js';

function history(team = false) {
  const sessionId=randomUUID(), workspaceId=randomUUID(), requestId=randomUUID(), toolCallId='save-call', interactionId=randomUUID();
  const body: Omit<AuthoringProposal,'proposalDigest'> = {schemaVersion:1,proposalId:randomUUID(),ownerUserId:'admin',sessionId,requestId,targetId:'expert-fixed-target',baseline:{draftRevision:3,digest:'a'.repeat(64)},candidate:{kind:'expert',content:{name:'目标专家',description:'资料核对',instructions:'保留未知项',allowedTools:[],skillIds:[]}},summary:'只调整说明',createdAt:new Date().toISOString()};
  if (team && body.candidate.kind === 'expert') {
    body.schemaVersion = 3;
    body.before = structuredClone(body.candidate);
    body.baseline!.digest = capabilityDigest(body.before.content);
    body.candidate.content = {...body.candidate.content, allowedTools:['subagent'], modes:['interactive'], maxTurns:4, delegateExperts:[]};
  }
  const proposal={...body,proposalDigest:proposalDigest(body)};
  const policy={decision:'ask',ruleId:'capability_authoring_save',reason:'确认实际候选后保存',version:'1'};
  const item:ConfirmationInteraction={schemaVersion:1,origin:{kind:'main'},allowSessionApproval:false,interactionId,workspaceId,sessionId,requestId,toolCallId,toolName:'capability_authoring_save',createdAt:body.createdAt,kind:'confirmation',status:'pending',action:{title:'保存专家草稿',description:proposal.summary,parameters:{proposalId:proposal.proposalId},payload:{type:'authoring',authoring:{proposal}}},rule:{ruleId:policy.ruleId,reason:policy.reason,version:policy.version}};
  const receipt=authoringReceipt(proposal,proposal.targetId!,4,'b'.repeat(64),{interactionId,toolCallId});
  // Focused native replay fixture: surrounding session/header/resource decoding has its own tests.
  const entries=[
    {type:'custom',customType:RESOURCE_ENTRY,data:{requestId}},
    {type:'message',message:{role:'assistant',content:[{type:'toolCall',id:toolCallId,name:item.toolName,arguments:item.action.parameters}]}},
    {type:'custom',customType:COMMAND_POLICY,data:{schemaVersion:1,origin:{kind:'main'},mode:'auto',subjectKind:'authoring',workspaceId,sessionId,requestId,seatId:'account-admin',toolCallId,toolName:item.toolName,parameters:item.action.parameters,policy}},
    {type:'custom',customType:INTERACTION_REQUESTED,data:{requestId,seatId:'account-admin',interaction:item}},
    {type:'custom',customType:INTERACTION_RESOLVED,data:{requestId,seatId:'account-admin',interaction:{...item,status:'approved',resolvedAt:body.createdAt}}},
    {type:'message',message:{role:'toolResult',toolCallId,toolName:item.toolName,isError:false,content:[{type:'text',text:JSON.stringify(receipt)}],details:{authoringReceipt:receipt,commandPolicy:policy,executionStarted:true}}},
  ] as unknown as SessionEntry[];
  return {entries,sessionId,workspaceId};
}

test('replay rejects changed saved target and baseline rather than projecting a successful save',()=>{
  const fixture=history();
  expect(interactionHistory(fixture.entries,fixture.workspaceId,fixture.sessionId,undefined,'account-admin')[0]).toMatchObject({status:'approved',execution:'succeeded'});
  for(const field of ['target','baseline'] as const){
    const altered=structuredClone(fixture.entries);const entry=altered.at(-1)!;
    if(entry.type!=='message'||entry.message.role!=='toolResult')throw Error('fixture');
    const details=entry.message.details as {authoringReceipt:AuthoringReceipt};
    if(field==='target')details.authoringReceipt.targetId='expert-another-target';
    else details.authoringReceipt.baseline={draftRevision:2,digest:'a'.repeat(64)};
    expect(()=>interactionHistory(altered,fixture.workspaceId,fixture.sessionId,undefined,'account-admin'),field).toThrow();
  }
});

test('unified history binds team confirmation to the session, request, record version and digest', () => {
  const {entries, workspaceId, sessionId} = history(true);
  const resource = entries[0];
  if (resource.type !== 'custom') throw Error('fixture');
  const {requestId} = resource.data as {requestId:string};
  const seatId = 'account-admin';
  const digest = 'a'.repeat(64);
  const expertRef = {expertId:'axon-general', revisionId:'rev-' + digest};
  const binding = {schemaVersion:1, sessionId, workspaceId, seatId, expertRef, digest, boundAt:new Date().toISOString(), userId:'admin'};
  const manifest = {schemaVersion:1, requestId, sessionId, workspaceId, expertRef, digest, skills:[], identity:{seatId, userId:'admin'},
    mode:'interactive', tools:['capability_authoring_save'], model:{id:'test', version:'1'}, runtime:'fixture'};
  entries.splice(1, 0, {...resource, customType:EXECUTION_MANIFEST, data:manifest});
  entries.unshift({...resource, customType:EXPERT_BINDING, data:binding});
  Object.assign(resource.data as object, {
    task:{id:randomUUID(), title:'私密空间', goal:'', visibility:'private'},
    schemaVersion:3, status:'available', workspaceId, editableFileIds:['workspace'],
    instructions:['common','workspace'].map(fileId => ({fileId, name:fileId, content:'', hash:null, editable:fileId === 'workspace'})),
    skills:[{id:'expert-manager', name:'expert-manager', description:'管理方法', version:'1', hash:'a'.repeat(64)}],
    readSkills:[],
  });
  expect(validateHistoryEvidence(entries, workspaceId, sessionId)?.status).toBe('interrupted');
  for (const type of [INTERACTION_REQUESTED, INTERACTION_RESOLVED]) {
    const until = entries.findIndex(entry => entry.type === 'custom' && entry.customType === type);
    const incomplete = entries.slice(0, until + 1);
    expect(validateHistoryEvidence(incomplete, workspaceId, sessionId)?.status).toBe('interrupted');
    expect(interactionHistory(incomplete,workspaceId,sessionId)[0]).not.toMatchObject({execution:'succeeded'});
  }
  expect(() => validateHistoryEvidence(entries, workspaceId, sessionId, true)).toThrow();
  const outside = structuredClone(entries);
  if (outside[1].type !== 'custom') throw Error('fixture');
  Object.assign(outside[1].data as object, {task:{id:randomUUID(),title:'业务任务',goal:'',visibility:'public'}});
  expect(() => validateHistoryEvidence(outside, workspaceId, sessionId)).toThrow();
  delete (outside[1].data as {task?:unknown}).task;
  expect(() => validateHistoryEvidence(outside, workspaceId, sessionId)).toThrow();
  for (const type of [EXPERT_BINDING, EXECUTION_MANIFEST]) {
    const incomplete = entries.filter(entry => entry.type !== 'custom' || entry.customType !== type);
    expect(() => validateHistoryEvidence(incomplete, workspaceId, sessionId)).toThrow();
  }
  const replay = (records: SessionEntry[]) => interactionHistory(records, workspaceId, sessionId, undefined, 'account-admin');
  expect(replay(entries)[0]).toMatchObject({schemaVersion:1, status:'approved', execution:'succeeded'});
  expect(() => interactionHistory(entries, workspaceId, randomUUID())).toThrow();
  for (const mutation of ['request', 'record', 'candidate', 'field', 'version', 'missing-delegation']) {
    const forged = structuredClone(entries);
    const requested = forged.find(entry => entry.type === 'custom' && entry.customType === INTERACTION_REQUESTED);
    if (requested?.type !== 'custom') throw Error('fixture');
    const data = requested.data as {requestId:string; interaction:ConfirmationInteraction};
    if (data.interaction.action.payload.type !== 'authoring') throw Error('fixture');
    const proposal = data.interaction.action.payload.authoring.proposal;
    if (proposal.candidate.kind !== 'expert') throw Error('fixture');
    if (mutation === 'request') data.requestId = randomUUID();
    if (mutation === 'record') Object.assign(data.interaction,{schemaVersion:4});
    if (mutation === 'candidate') proposal.candidate.content.maxTurns = 3;
    if (mutation === 'field') Object.assign(proposal.candidate.content,{privateToken:'forged'});
    if (mutation === 'version') proposal.schemaVersion = 2;
    if (mutation === 'missing-delegation') proposal.candidate = structuredClone(proposal.before!);
    // For the semantic checks, even a recomputed proposal digest cannot authorize the altered evidence.
    if (mutation !== 'candidate') {
      const {proposalDigest:_digest, ...body} = proposal;
      void _digest;
      proposal.proposalDigest = proposalDigest(body);
    }
    expect(() => replay(forged), mutation).toThrow();
  }
});
