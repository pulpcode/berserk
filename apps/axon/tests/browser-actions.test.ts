import { expect, it, vi } from 'vitest';
import { browserActionTools, mixedBrowserBatch } from '../src/pi/browser-actions.js';
import { BrowserSnapshot } from '../src/pi/browser-snapshot.js';
import { ApprovalEngine, SessionApprovalStore } from '../src/pi/approval-engine.js';
import type { ConfirmationInteraction, EffectiveApprovalMode } from '../src/contracts/interactions.js';

function fixture(mode:EffectiveApprovalMode,risk='uncertain',name='browser_set') {
  const channel = new BrowserSnapshot(new AbortController().signal);
  channel.observed = true;
  const request = vi.spyOn(channel,'request').mockResolvedValue(JSON.stringify({risk,token:'local',target:'草稿'}));
  const invalidate = vi.fn();
  const tool = browserActionTools(channel,'http://127.0.0.1:4319',vi.fn(),invalidate).find(t=>t.name===name)!;
  const review = vi.fn(async (item:ConfirmationInteraction):Promise<ConfirmationInteraction> =>
    ({...item,status:'approved',approvedScope:'once'}));
  const engine = new ApprovalEngine({mode,store:new SessionApprovalStore(),reviewer:{review},authorize:vi.fn()});
  const record = vi.fn();
  const args = {ref:'e1',...(name==='browser_set'?{value:'private test sample'}:{})};
  const evaluate = (toolCallId='a')=>engine.evaluate(tool,{toolCallId,args,rawArgs:args},{
    workspaceId:'w',sessionId:'s',seatId:'seat',requestId:'r',origin:{kind:'main'},authorize:vi.fn(),record,
  });
  const run = (input=args)=>tool.execute('a',input,undefined,undefined,{} as never);
  return {evaluate,run,request,review,record,invalidate,args};
}

it('blocks the entire mixed batch but permits ordinary text and read-only batches',()=>{
  const action = {type:'toolCall',name:'browser_press'};
  const read = {type:'toolCall',name:'browser_read'};
  expect(mixedBrowserBatch([read,action])).toBe(true);
  expect(mixedBrowserBatch([action,action])).toBe(true);
  expect(mixedBrowserBatch([{type:'text'},action])).toBe(false);
  expect(mixedBrowserBatch([read,read])).toBe(false);
});

it('forces one approval on commits, masks typed content and rejects changed values and repeat ids',async()=>{
  const f = fixture('auto','commit');
  expect(await f.evaluate()).toBeUndefined();
  expect(f.review.mock.calls[0][0].allowSessionApproval).toBe(false);
  expect(JSON.stringify([f.review.mock.calls,f.record.mock.calls])).not.toContain(f.args.value);
  await expect(f.run({...f.args,value:'changed'})).rejects.toThrow();
  expect(await f.evaluate()).toMatchObject({block:true});
  expect(f.request).toHaveBeenCalledTimes(1);
});

it('never retries or accepts new action ids on ambiguous transport failure',async()=>{
  const f=fixture('auto','routine');
  await f.evaluate();
  expect(f.review).not.toHaveBeenCalled();
  f.request.mockRejectedValueOnce(Error('disconnected'));
  expect(await f.run()).toMatchObject({details:{dispatch:'unknown'}});
  expect(f.invalidate).toHaveBeenCalledOnce();
  expect(await f.evaluate('b')).toMatchObject({block:true});
  expect(f.request).toHaveBeenCalledTimes(2);
});

it('respects plan and manual modes and refuses execution after rejection',async()=>{
  const plan=fixture('plan');
  expect(await plan.evaluate()).toMatchObject({block:true});
  expect(plan.request).not.toHaveBeenCalled();
  const f=fixture('manual','routine');
  f.review.mockImplementationOnce(async item=>({...item,status:'rejected'}));
  expect(await f.evaluate()).toMatchObject({block:true});
  await expect(f.run()).rejects.toThrow();
  expect(f.request).toHaveBeenCalledOnce();
});

it('blocks new actions and invalidates stale reads on a busy timeout',async()=>{
  const f=fixture('auto','routine');
  await f.evaluate();
  f.request.mockResolvedValueOnce(JSON.stringify({dispatch:'sent',pending:true,evidence:'仍在加载'}));
  await f.run();
  expect(f.invalidate).toHaveBeenCalledWith(true);
  expect(await f.evaluate('b')).toMatchObject({block:true});
});

it('discloses scrolling at approval and invalidates reads even when the click is withheld',async()=>{
  const f = fixture('auto','uncertain','browser_click');
  f.request.mockResolvedValueOnce(JSON.stringify({risk:'uncertain',token:'local',target:'分页',willScroll:true}));
  expect(await f.evaluate()).toBeUndefined();
  expect(JSON.stringify(f.review.mock.calls)).toContain('滚入视口后点击');
  expect(f.invalidate).not.toHaveBeenCalled();
  f.request.mockResolvedValueOnce(JSON.stringify({dispatch:'not_sent',effect:'unverified',postcondition:'not_checked',scrollAttempted:true,evidence:'未点击'}));
  await f.run();
  expect(f.invalidate).toHaveBeenCalledWith(false);
});
