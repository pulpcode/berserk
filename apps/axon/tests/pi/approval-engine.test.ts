import { describe, expect, it, vi } from 'vitest';
import { Type } from 'typebox';
import { ApprovalEngine, InteractionMutexQueue, SessionApprovalStore, type ApprovalInvocation } from '../../src/pi/approval-engine.js';
import { guardedTool, safetyTraits, type GateCheckOutcome, type ToolRiskTier } from '../../src/pi/guarded-tools.js';
import type { ConfirmationInteraction, EffectiveApprovalMode } from '../../src/contracts/interactions.js';
const deferred = () => { let resolve!:()=>void; const promise=new Promise<void>(done=>{resolve=done;}); return {promise,resolve}; };
function fixture(mode:EffectiveApprovalMode,tier:ToolRiskTier='R2_SANDBOX_GUARDED') {
  const store=new SessionApprovalStore();
  const review=vi.fn(async (item:ConfirmationInteraction):Promise<ConfirmationInteraction>=>({...item,status:'approved',approvedScope:'session'}));
  const engine=new ApprovalEngine({mode,store,reviewer:{review},authorize:vi.fn()});
  const record=vi.fn();
  const invocation:ApprovalInvocation={workspaceId:'workspace',sessionId:'session',requestId:'request',seatId:'seat',origin:{kind:'main'},authorize:vi.fn(),record};
  const rejected=vi.fn(),approved=vi.fn();
  const prepare=vi.fn(async ():Promise<GateCheckOutcome>=>({kind:'ask',policy:{decision:'ask',ruleId:'test.ask',reason:'review',version:'1'},title:'review',description:'review',payload:{type:'bash',command:'script',cwd:'/workspace',destructive:false},allowSessionApproval:true,onRejected:rejected,onApproved:approved}));
  const tool=guardedTool({name:'bash',label:'bash',description:'bash',parameters:Type.Object({}),execute:async()=>({content:[],details:{}})},{subjectKind:'bash',traits:safetyTraits(tier),checkPermissions:prepare,trust:async()=>({key:'script',fingerprint:'v1'})});
  const call={toolCallId:'call',args:{},rawArgs:{}};
  return {engine,store,review,record,invocation,rejected,approved,prepare,tool,call};
}
describe('approval engine funnel',()=>{
  it.each(['plan','auto','manual','non_interactive'] as const)('allows readonly operations in %s without preparation',async mode=>{
    const f=fixture(mode,'R0_READ'); expect(await f.engine.evaluate(f.tool,f.call,f.invocation)).toBeUndefined(); expect(f.prepare).not.toHaveBeenCalled(); expect(f.review).not.toHaveBeenCalled();
  });
  it('blocks plan writes before preparation or trust lookup',async()=>{
    const f=fixture('plan','R3_BUSINESS_COMMIT'); const trust=vi.fn(); f.tool.trust=trust;
    expect(await f.engine.evaluate(f.tool,f.call,f.invocation)).toMatchObject({block:true});expect(f.prepare).not.toHaveBeenCalled();expect(trust).not.toHaveBeenCalled();expect(f.record.mock.calls[0][0]).toMatchObject({subjectKind:'bash',mode:'plan',policy:{decision:'deny'}});
  });
  it.each(['auto','non_interactive'] as const)('allows ordinary writes in %s',async mode=>{
    const f=fixture(mode,'R1_WORKSPACE_WRITE');expect(await f.engine.evaluate(f.tool,f.call,f.invocation)).toBeUndefined();expect(f.prepare).not.toHaveBeenCalled();
  });
  it('manual writes require review and background asks return recoverable blocks',async()=>{
    const manual=fixture('manual','R1_WORKSPACE_WRITE');await manual.engine.evaluate(manual.tool,manual.call,manual.invocation);expect(manual.review).toHaveBeenCalledOnce();
    const background=fixture('non_interactive');expect(await background.engine.evaluate(background.tool,background.call,background.invocation)).toMatchObject({block:true});expect(background.review).not.toHaveBeenCalled();expect(background.rejected).toHaveBeenCalledOnce();
  });
  it.each(['business','destructive'] as const)('never reuses session grants for %s operations',async kind=>{
    const f=fixture('auto',kind==='business'?'R3_BUSINESS_COMMIT':'R2_SANDBOX_GUARDED');if(kind==='destructive')f.tool.traits.isDestructive=()=>true;
    f.store.grant({key:'script',fingerprint:'v1'});await f.engine.evaluate(f.tool,f.call,f.invocation);expect(f.review).toHaveBeenCalledOnce();expect(f.review.mock.calls[0][0].allowSessionApproval).toBe(false);
  });
  it('matches unchanged script grants and rechecks current fingerprints',async()=>{
    const f=fixture('auto');let fingerprint='v1';f.tool.trust=async()=>({key:'script',fingerprint});
    await f.engine.evaluate(f.tool,f.call,f.invocation);await f.engine.evaluate(f.tool,f.call,f.invocation);expect(f.review).toHaveBeenCalledTimes(1);expect(f.record.mock.calls.at(-1)![0]).toMatchObject({subjectKind:'bash',policy:{sessionMatched:true}});
    fingerprint='v2';await f.engine.evaluate(f.tool,f.call,f.invocation);expect(f.review).toHaveBeenCalledTimes(2);
  });
  it('retains the declared audit subject on a session trust match',async()=>{
    const f=fixture('auto');f.tool.subjectKind='network';f.tool.name='network';f.store.grant({key:'script',fingerprint:'v1'});
    await f.engine.evaluate(f.tool,f.call,f.invocation);expect(f.record.mock.calls[0][0]).toMatchObject({subjectKind:'network',policy:{sessionMatched:true}});
  });
  it('cleans prepared queued work when aborted before presentation',async()=>{
    const f=fixture('auto');const hold=deferred();const occupying=f.engine.queue.run(()=>hold.promise);const controller=new AbortController();
    const run=f.engine.evaluate(f.tool,f.call,f.invocation,controller.signal);await vi.waitFor(()=>expect(f.prepare).toHaveBeenCalledOnce());
    const rejected=expect(run).rejects.toThrow('cancelled');controller.abort(new Error('cancelled'));await rejected;expect(f.review).not.toHaveBeenCalled();expect(f.rejected).toHaveBeenCalledOnce();hold.resolve();await occupying;
  });
  it('validates live trust and clears session grants',async()=>{
    const store=new SessionApprovalStore();store.grant({key:'domain:example.com'});expect(await store.matches({key:'domain:example.com',validate:async()=>false})).toBe(false);expect(await store.matches({key:'domain:example.com',validate:async()=>true})).toBe(true);store.clear();expect(await store.matches({key:'domain:example.com'})).toBe(false);
  });
  it('cleans prepared resources when an awaiting confirmation is cancelled',async()=>{
    const f=fixture('auto');const hold=deferred();f.review.mockImplementation(async()=>{await hold.promise;throw new Error('cancelled');});
    const run=f.engine.evaluate(f.tool,f.call,f.invocation);await vi.waitFor(()=>expect(f.review).toHaveBeenCalledOnce());hold.resolve();await expect(run).rejects.toThrow('cancelled');expect(f.rejected).toHaveBeenCalledOnce();
  });
});
describe('interaction queue',()=>{
  it('preserves FIFO when a middle waiter aborts before the active reviewer finishes',async()=>{
    const queue=new InteractionMutexQueue();const hold=deferred();const order:string[]=[];const controller=new AbortController();
    const first=queue.run(async()=>{order.push('first');await hold.promise;order.push('first-finished');});
    const middle=queue.run(async()=>{order.push('middle');},controller.signal);const rejected=expect(middle).rejects.toThrow('cancelled');
    const last=queue.run(async()=>{order.push('last');});controller.abort(new Error('cancelled'));await rejected;await Promise.resolve();expect(order).toEqual(['first']);hold.resolve();await Promise.all([first,last]);expect(order).toEqual(['first','first-finished','last']);
  });
});

describe('sandbox network approval', () => {
  const input = {
    toolCallId: 'call', parameters: {}, protocol: 'http' as const, host: 'service.example.com',
    port: 8080, method: 'GET', targetKind: 'private' as const, resolvedAddresses: ['10.1.2.3', '10.1.2.4'],
  };
  it('binds session grants to the endpoint, address class and canonical private answer set', async () => {
    const { engine, invocation, review } = fixture('auto');
    const decide = (target: Parameters<ApprovalEngine['evaluateNetworkEgress']>[0]) => engine.evaluateNetworkEgress(target, invocation);
    await decide({ ...input, allowRule: { ruleId: 'network.allowed_domain', reason: 'trusted' } });
    expect(review.mock.calls[0][0].action).toMatchObject({
      description: expect.stringContaining('明文'),
      payload: { targetKind: 'private', resolvedAddresses: input.resolvedAddresses, sessionKey: 'network:http://service.example.com:8080' },
    });
    expect(await decide({ ...input, resolvedAddresses: ['10.1.2.4', '10.1.2.3', '10.1.2.4'] })).toMatchObject({ allowed: true });
    expect(review).toHaveBeenCalledTimes(1);
    await decide({ ...input, protocol: 'https', method: 'CONNECT' });
    expect(review.mock.calls[1][0].action.description).toContain('隧道');
    await decide({ ...input, port: 9090 });
    await decide({ ...input, host: 'other.example.com' });
    await decide({ ...input, resolvedAddresses: ['10.1.2.3'] });
    await decide({ ...input, targetKind: 'public', resolvedAddresses: ['1.1.1.1'] });
    await decide({ ...input, targetKind: 'public', resolvedAddresses: ['8.8.8.8'] });
    expect(review).toHaveBeenCalledTimes(6);
    await decide(input);
    expect(review).toHaveBeenCalledTimes(7);
    expect(await decide({ ...input, denyRule: { ruleId: 'network.blocked_domain', reason: 'blocked' } })).toMatchObject({ allowed: false });
  });
  it.each(['plan', 'non_interactive'] as const)('blocks local targets before trust or allow rules in %s', async mode => {
    const { engine, store, invocation, review } = fixture(mode);
    const matches = vi.spyOn(store, 'matches').mockResolvedValue(true);
    const result = await engine.evaluateNetworkEgress({ ...input, allowRule: { ruleId: 'network.allowed_domain', reason: 'trusted' } }, invocation);
    expect(result.allowed).toBe(false);
    expect(matches).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });
  it('requires resolved addresses and never reuses one-time approval', async () => {
    const { engine, invocation, review } = fixture('auto');
    review.mockImplementation(async item => ({ ...item, status: 'approved', approvedScope: 'once' }));
    expect((await engine.evaluateNetworkEgress({ ...input, resolvedAddresses: [] }, invocation)).allowed).toBe(false);
    await engine.evaluateNetworkEgress(input, invocation);
    await engine.evaluateNetworkEgress(input, invocation);
    expect(review).toHaveBeenCalledTimes(2);
  });
});
