import { expect, it } from 'vitest';
import type { SliceTurnCheckpoint } from '../../src/contracts/live-turn';
import type { Interaction, PublicMessage, SessionSnapshot } from '../../src/contracts';
import { mergeTurnCheckpoint } from '../../src/web/turn-checkpoint';

const message = (id: string, text: string): PublicMessage => ({ id, requestId: id, role: 'assistant', text });
const pending: Interaction = { schemaVersion: 1, interactionId: 'q', requestId: 'a', sessionId: 'session', workspaceId: 'w',
  toolCallId: 'ask', toolName: 'ask', createdAt: '', kind: 'question', status: 'pending', questions: [] };
const current: SessionSnapshot = { approvalMode: 'auto', id: 'session', title: 'current', workspaceId: 'w', updatedAt: '', active: { requestId: 'b', status: 'stopping' },
  lastResult: null, messages: [message('a', 'partial'), message('b', 'latest')], interactions: [pending] };

it('reconciles an older terminal including resolved interactions, retaining a newer active request and its text', () => {
  const snapshot: SessionSnapshot = { ...current, title: 'old', active: null, lastResult: { status: 'cancelled', requestId: 'a' },
    turns: [{ requestId: 'a', status: 'cancelled' }], messages: [message('a', 'finished')], interactions: [{ ...pending, status: 'answered' }] };
  const recovered = mergeTurnCheckpoint(current, { sessionId: 'session', requestId: 'a', epoch: 'old', seq: 30, status: 'cancelled', snapshot });
  expect(recovered.messages.map(m => m.text)).toEqual(['finished', 'latest']);
  expect(recovered.active).toEqual(current.active);
  expect(recovered.title).toBe(current.title);
  expect(recovered.interactions?.[0].status).toBe('answered');
  expect(recovered.turns).toEqual(snapshot.turns);
});

it('does not roll a local stop or newer input revision back to an earlier active baseline', () => {
  const before = { ...current, inputQueue: { requestId: 'b', revision: 3, available: true, items: [] } };
  const snapshot: SessionSnapshot = { ...before, active: { requestId: 'b', status: 'responding' }, inputQueue: { ...before.inputQueue, revision: 2 } };
  const recovered = mergeTurnCheckpoint(before, { sessionId: 'session', requestId: 'b', seq: 7, epoch: 'e', status: 'active', snapshot });
  expect(recovered.active?.status).toBe('stopping');
  expect(recovered.inputQueue?.revision).toBe(3);
});

it('retains a local answer across a delayed pending or absent copy of the question', () => {
  const answered: Interaction = { ...pending, status: 'answered' };
  const before: SessionSnapshot = { ...current, active: { requestId: 'a', status: 'responding' }, interactions: [answered] };
  for (const interactions of [[pending], []]) {
    const recovered = mergeTurnCheckpoint(before, { sessionId: 'session', requestId: 'a', seq: 20, epoch: 'e', status: 'active',
      snapshot: { ...before, interactions } });
    expect(recovered.interactions).toEqual([answered]);
  }
});

it('uses the reauthorized full history while retaining subsequent turns, local answers and their leaf', () => {
  const tool = (requestId: string): PublicMessage => ({id: requestId + ':tool', requestId, role: 'tool', text: '受限结果',
    toolCallId: 'query', taskDiscovery: { schemaVersion: 1, requestId, toolCallId: 'query', queriedAt: '',
      inputs: [], tasks: [], spatialResults: [] }});
  const safe = (requestId: string): PublicMessage => ({...tool(requestId), taskDiscovery: null, text: '权限已撤销'});
  const question = {...pending, requestId: 'c', status: 'answered' as const};
  const before: SessionSnapshot = {...current, historyLeaf:'leaf-c', active:{requestId:'c',status:'stopping'}, interactions:[question],
    turns:[{requestId:'a',status:'succeeded'}, {requestId:'b',status:'succeeded'}],
    messages:[message('before','旧副本'), tool('before'), message('a','旧正文'), message('b','后继轮 B'), tool('b'), message('c','后继轮 C')]};
  const snapshot: SessionSnapshot = {...before, historyLeaf:'leaf-a', active:null,
    turns:[{requestId:'a',status:'succeeded'}], interactions:[],
    messages:[safe('before'), message('a','最终正文'), message('b','较早的 B'), safe('b')]};
  const merged = mergeTurnCheckpoint(before, {scope:'full',sessionId:'session',requestId:'a',epoch:'old',seq:40,status:'succeeded',snapshot});
  expect(merged.messages).toEqual([safe('before'), message('a','最终正文'), message('b','后继轮 B'), safe('b'), message('c','后继轮 C')]);
  expect(merged.turns).toEqual(before.turns);
  expect(merged.interactions).toEqual([question]);
  expect(merged.active).toEqual(before.active);
  expect(merged.historyLeaf).toBe('leaf-c');
});

it('replaces the slice once and preserves local answers and approvals across repeated active checkpoints', () => {
  const approval: Interaction = {...pending, kind:'confirmation', origin:{kind:'main'}, allowSessionApproval:false, status:'approved', execution:'succeeded',
    interactionId:'approve', toolCallId:'run', action:{title:'执行', description:'', parameters:{}, payload:{type:'demo',content:'执行'}}, rule:{ruleId:'rule', reason:'', version:'1'}};
  const answer: Interaction = {...pending, status:'answered'};
  const before: SessionSnapshot = {...current, historyLeaf:'base', active:{requestId:'a',status:'responding'},
    messages:[message('prior','前轮'),message('a','收到一半')], interactions:[answer, approval]};
  const state: SliceTurnCheckpoint = {scope:'turn',sessionId:'session',requestId:'a',epoch:'epoch',seq:8,status:'active',baseLeaf:'base',historyLeaf:'base',
    turn:{...before, messages:[message('a','补齐正文')], interactions:[pending, {...approval, status:'pending', execution:undefined}]}};
  const merged = mergeTurnCheckpoint(mergeTurnCheckpoint(before, state), state);
  expect(merged.messages).toEqual([message('prior','前轮'),message('a','补齐正文')]);
  expect(merged.interactions).toEqual([answer,approval]);
});
