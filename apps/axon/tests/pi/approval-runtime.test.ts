import { RequestError } from '../../src/contracts/errors.js';
import { createApp } from '../../src/server/app.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionService } from '../../src/session/session-service.js';
import { DockerExecutionService, type DockerRunner } from '../../src/execution/docker.js';
import { fakeRuntime, testConfig } from './fake-runtime.js';
import { currentInteraction } from '../../src/web/InteractionCard.js';

const clean: Array<() => Promise<void>> = [];
afterEach(async () => {for(const fn of clean.splice(0).reverse()) await fn();});
async function setup(reply: Parameters<typeof fakeRuntime>[1]) {
  const dir=await mkdtemp(join(tmpdir(),'approval-runtime-'));clean.push(() => rm(dir,{recursive:true,force:true}));
  const config=testConfig(dir,{agentRunTimeoutMs:10000});
  const fake=await fakeRuntime(config,reply);
  const commands:string[]=[];
  const files=new Map<string,string>([['/workspace/test.py','print(1)'],['/workspace/test.sh','echo 1'],['/workspace/existing.txt','hello']]);
  const runner:DockerRunner=async (args,options) => {
    const helper=args.indexOf('/opt/axon/files.py');
    if(helper >= 0) {
      const op=args[helper+1], path=args[helper+2];
      if(op === 'stat') return {code:0,stdout:Buffer.from(JSON.stringify({directory:path === '/workspace',mtimeMs:100,size:Buffer.byteLength(files.get(path) ?? '')})),stderr:Buffer.alloc(0)};
      if(op === 'exists') return {code:0,stdout:Buffer.from(String(path === '/workspace' || files.has(path))),stderr:Buffer.alloc(0)};
      if(op === 'read') return files.has(path) ? {code:0,stdout:Buffer.from(files.get(path)!),stderr:Buffer.alloc(0)} : {code:1,stdout:Buffer.alloc(0),stderr:Buffer.from('missing')};
      if(op === 'write') {files.set(path,options?.input?.toString() ?? '');return {code:0,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};}
    }
    if(args.includes('/opt/axon/command.py')) {commands.push(options?.input?.toString() ?? '');options?.onData?.(Buffer.from('ok'));}
    return {code:0,stdout:Buffer.from(args[0] === 'info' ? 'linux' : ''),stderr:Buffer.alloc(0)};
  };
  const lab=await SessionService.create(config,fake.runtime,new DockerExecutionService({instanceId:dir},runner));clean.push(() => lab.close());
  return {lab,config,fake,commands,files,session:await lab.createSession()};
}
it('persists plan mode, blocks writes before prepare, and retains a transient read-only reminder',async () => {
  const state=await setup((_ctx,index) => index === 0 ? {tools:[{name:'bash',arguments:{command:'touch report.txt'}}]} : {text:'planned'});
  const app=await createApp(state.lab);clean.push(() => app.close());
  expect((await app.inject({method:'POST',url:`/api/sessions/${state.session.id}/approval-mode`,payload:{mode:'plan'}})).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:`/api/sessions/${state.session.id}/approval-mode`,payload:{mode:'unsafe'}})).statusCode).toBe(400);
  await state.lab.start(state.session.id,'plan only').run(() => {});
  expect(state.commands).toEqual([]);
  expect(state.lab.get(state.session.id)).toMatchObject({approvalMode:'plan',lastResult:{status:'succeeded'}});
  expect(state.fake.calls[0].context.systemPrompt).toContain('规划');
  expect(state.lab.get(state.session.id).interactions).toEqual([]);
  await state.lab.close();
  const restored=await SessionService.create(state.config,state.fake.runtime);clean.push(() => restored.close());
  expect(restored.get(state.session.id).approvalMode).toBe('plan');
});
it('manual confirms ordinary writes and forwards rejection feedback in the same native loop',async () => {
  const state=await setup((_ctx,index) => index === 0 ? {tools:[{name:'bash',arguments:{command:'touch report.txt'}}]} : {text:'revised'});
  state.lab.selectApprovalMode(state.session.id,'manual');
  const run=state.lab.start(state.session.id,'write');const done=run.run(() => {});
  await vi.waitFor(() => expect(state.lab.get(state.session.id).interactions?.[0]?.status).toBe('pending'));
  const item=state.lab.get(state.session.id).interactions![0];
  expect(() => state.lab.selectApprovalMode(state.session.id,'auto')).toThrow('等待');
  state.lab.respondInteraction(state.session.id,item.interactionId,{requestId:run.requestId,kind:'confirmation',decision:'reject',feedback:'先整理目录'});
  await done;
  expect(state.commands).toEqual([]);expect(state.fake.calls).toHaveLength(2);
  expect(JSON.stringify(state.fake.calls[1].context.messages)).toContain('先整理目录');
});
it('bubbles two child confirmations through the parent snapshot and response endpoint without granting AskUser',async () => {
  const state=await setup((ctx,index) => {
    if(index === 0) return {tools:['one','two'].map(task => ({name:'subagent',arguments:{agent:'review-script',task}}))};
    if(!ctx.systemPrompt?.includes('你是子 Agent')) return {text:'joined'};
    return ctx.messages.some(item => item.role === 'toolResult') ? {text:'child done'} : {tools:[{name:'bash',arguments:{command:'python -c "print(1)"'}}]};
  });
  const expert=await state.lab.capabilities.registerExpert({expertId:'review-script',name:'review-script',description:'script reviewer',instructions:'review',releaseVersion:'1',system:false,selectable:false,modes:['delegated'],allowedTools:['bash'],skills:[]});
  const team=await state.lab.capabilities.registerExpert({expertId:'review-team',name:'review-team',description:'team',instructions:'delegate',releaseVersion:'1',system:false,selectable:true,modes:['interactive'],allowedTools:['subagent','bash'],skills:[],delegateExperts:[{expertId:expert.expertId,revisionId:expert.revisionId}]});
  const session=await state.lab.createSession(undefined,undefined,undefined,undefined,undefined,{expertRef:{expertId:team.expertId,revisionId:team.revisionId},expectedDigest:team.digest,clientActionId:randomUUID()});
  state.lab.setModelConcurrency(3);
  const app=await createApp(state.lab);clean.push(() => app.close());
  const run=state.lab.start(session.id,'run children');const seen:string[]=[];
  const approved:string[]=[];
  const done=run.run(event => {if(event.type === 'interaction.updated' && event.interaction.status === 'pending') seen.push(event.interaction.interactionId);});
  for(let index=0;index<2;index++) {
    await vi.waitFor(() => expect(currentInteraction(state.lab.get(session.id))?.status).toBe('pending'),{timeout:4000});
    const snapshot=state.lab.get(session.id), item=currentInteraction(snapshot)!;
    expect(snapshot.active?.phase).toBe('waiting_confirmation');
    expect(state.lab.activity().sessions.find(entry => entry.id === session.id)?.active?.phase).toBe('waiting_confirmation');
    expect(() => state.lab.submitInput(session.id,{submissionId:randomUUID(),expectedRequestId:run.requestId,mode:'steer',text:'插话'})).toThrow('请先回答或确认');
    expect(snapshot.interactions?.filter(item => item.status === 'pending')).toHaveLength(1);
    expect(item).toMatchObject({sessionId:session.id,requestId:run.requestId,kind:'confirmation',origin:{kind:'subagent'}});
    const response=await app.inject({method:'POST',url:`/api/sessions/${session.id}/interactions/${item.interactionId}/response`,payload:{requestId:run.requestId,kind:'confirmation',decision:'approve'}});
    expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({sessionId:session.id,requestId:run.requestId});approved.push(item.interactionId);
  }
  await done;
  expect(seen).toHaveLength(2);expect(new Set(seen).size).toBe(2);
  expect(state.lab.get(session.id).subagents?.map(child => child.status)).toEqual(['succeeded','succeeded']);
  for(const call of state.fake.calls.filter(call => call.context.systemPrompt?.includes('你是子 Agent'))) expect(call.context.tools?.some(tool => tool.name === 'ask_user')).toBe(false);
  expect(state.lab.get(session.id).interactions).toHaveLength(2);
  expect(state.lab.respondInteraction(session.id,approved[0],{requestId:run.requestId,kind:'confirmation',decision:'approve'})).toMatchObject({sessionId:session.id,requestId:run.requestId,status:'approved'});
  await state.lab.close();
  const restored=await SessionService.create(state.config,state.fake.runtime);clean.push(() => restored.close());
  expect(restored.get(session.id).recoveryWarning).toBeUndefined();
  expect(restored.get(session.id).interactions).toHaveLength(2);
  expect(restored.respondInteraction(session.id,approved[0],{requestId:run.requestId,kind:'confirmation',decision:'approve'})).toMatchObject({sessionId:session.id,requestId:run.requestId,status:'approved'});
});

it('softly rejects background asks and lets the same native turn continue',async () => {
  const state=await setup((_ctx,index) => index === 0 ? {tools:[{name:'bash',arguments:{command:'python -c "print(1)"'}}]} : {text:'continued safely'});
  await state.lab.start(state.session.id,'background',{},undefined,{background:true,jobId:randomUUID(),requestId:randomUUID()}).run(() => {});
  expect(state.commands).toEqual([]);expect(state.fake.calls).toHaveLength(2);
  expect(state.lab.get(state.session.id)).toMatchObject({lastResult:{status:'succeeded'},interactions:[]});
  expect(JSON.stringify(state.fake.calls[1].context.messages)).toContain('后台非交互模式');
});
it('remembers an approved shell script across requests (ignoring timeout changes) and asks again after its bytes change',async () => {
  let step=0;
  const state=await setup((_ctx,index) => index % 2 === 0 ? {tools:[{name:'bash',arguments:{command:'sh /workspace/test.sh',...(step++ === 1 ? {timeout:30} : {})}}]} : {text:'done'});
  const execute = async (approval:boolean) => {
    const run=state.lab.start(state.session.id,'run script');const done=run.run(() => {});
    if(approval) {
      await vi.waitFor(() => expect(state.lab.get(state.session.id).interactions?.some(item => item.status === 'pending')).toBe(true));
      const item=state.lab.get(state.session.id).interactions!.find(item => item.status === 'pending')!;
      expect(item).toMatchObject({allowSessionApproval:true});
      state.lab.respondInteraction(state.session.id,item.interactionId,{requestId:run.requestId,kind:'confirmation',decision:'approve_session'});
    }
    await done;
  };
  await execute(true);await execute(false);
  expect(state.commands).toHaveLength(2);expect(state.lab.get(state.session.id).interactions).toHaveLength(1);
  state.files.set('/workspace/test.sh','echo 2');await execute(true);
  expect(state.commands).toHaveLength(3);expect(state.lab.get(state.session.id).interactions).toHaveLength(2);
});
it('enforces reservation/write-admission guards on selectApprovalMode and prechecks unread files before manual confirmation',async () => {
  const state=await setup((_ctx,index) => index === 0 ? {tools:[{name:'write',arguments:{path:'existing.txt',content:'blind'}}]} : {text:'blocked without prompt'});
  let reserved=true;
  state.lab.backgroundHooks={isSessionReserved:id => reserved && id === state.session.id,isActive:() => reserved};
  expect(() => state.lab.selectApprovalMode(state.session.id,'manual')).toThrow('等待');
  reserved=false;
  const originalAcquire=state.lab.workspaces.acquireWrite.bind(state.lab.workspaces);
  const spy=vi.spyOn(state.lab.workspaces,'acquireWrite').mockImplementationOnce(() => {throw new RequestError('FORBIDDEN','导调只读不能写入。',403);});
  expect(() => state.lab.selectApprovalMode(state.session.id,'manual')).toThrow('导调只读');
  spy.mockImplementation(originalAcquire);
  state.lab.selectApprovalMode(state.session.id,'manual');
  await state.lab.start(state.session.id,'try blind write').run(() => {});
  expect(state.lab.get(state.session.id).interactions).toEqual([]);
  expect(JSON.stringify(state.fake.calls[1].context.messages)).toContain('尚未完整读取');
});

it('cancels network confirmation with disconnect reason and restores tool phase when sandbox socket closes or user rejects mid-command', async () => {
  let releaseCommand!: () => void;
  let commandStarted!: () => void;
  const started = new Promise<void>(resolve => { commandStarted = resolve; });
  const commandGate = new Promise<void>(resolve => { releaseCommand = resolve; });
  const dir = await mkdtemp(join(tmpdir(), 'approval-net-abort-'));
  clean.push(() => rm(dir, { recursive: true, force: true }));
  const config = testConfig(dir, { agentRunTimeoutMs: 10000 });
  const fake = await fakeRuntime(config, (_ctx, index) => index === 0
    ? { tools: [{ name: 'bash', arguments: { command: 'python3 /workspace/test.py' } }] }
    : { text: '命令已结束' });
  const runner: DockerRunner = async (args, options) => {
    const helper = args.indexOf('/opt/axon/files.py');
    if (helper >= 0) {
      const op = args[helper + 1], path = args[helper + 2];
      if (op === 'stat') return { code: 0, stdout: Buffer.from(JSON.stringify({ directory: path === '/workspace', mtimeMs: 100, size: 8 })), stderr: Buffer.alloc(0) };
      if (op === 'exists') return { code: 0, stdout: Buffer.from('true'), stderr: Buffer.alloc(0) };
      if (op === 'read') return { code: 0, stdout: Buffer.from('print(1)'), stderr: Buffer.alloc(0) };
    }
    if (args.includes('/opt/axon/command.py')) {
      commandStarted();
      await commandGate;
      options?.onData?.(Buffer.from('done'));
    }
    return { code: 0, stdout: Buffer.from(args[0] === 'info' ? 'linux' : ''), stderr: Buffer.alloc(0) };
  };
  const lab = await SessionService.create(config, fake.runtime, new DockerExecutionService({ instanceId: dir }, runner));
  clean.push(() => { releaseCommand(); return lab.close(); });
  const session = await lab.createSession();

  const run = lab.start(session.id, 'probe network');
  const done = run.run(() => {});
  try {
    await started;

    type InternalRecord = {
      workspaceId: string;
      seatId: string;
      manager: { getSessionId(): string; appendCustomEntry(type: string, data: Record<string, unknown>): void };
      active?: { id: string; approvalEngine?: import('../../src/pi/approval-engine.js').ApprovalEngine };
    };
    const record = (lab as unknown as { records: Map<string, InternalRecord> }).records.get(session.id)!;
    const engine = record.active!.approvalEngine!;
    const invocation = {
      workspaceId: record.workspaceId,
      sessionId: record.manager.getSessionId(),
      requestId: record.active!.id,
      seatId: record.seatId,
      origin: { kind: 'main' as const },
      authorize: () => {},
      record: (data: Record<string, unknown>) => record.manager.appendCustomEntry('axon.policy.v1', data),
    };

    // 1. Client socket disconnects while waiting for network approval -> accurate reason & tool phase restored.
    const netDisconnect = new AbortController();
    const firstNet = engine.evaluateNetworkEgress({
      toolCallId: 'call-1-0',
      parameters: { command: 'python3 /workspace/test.py' },
      host: 'timeout.example.test',
      port: 443,
      protocol: 'https',
      method: 'CONNECT',
    }, invocation, netDisconnect.signal).catch(error => error as Error);
    await vi.waitFor(() => expect(lab.get(session.id).active?.phase).toBe('waiting_confirmation'));
    netDisconnect.abort();
    expect(await firstNet).toBeInstanceOf(Error);
    expect(lab.get(session.id).active).toMatchObject({ phase: 'tool', toolName: 'bash' });
    expect(lab.get(session.id).interactions?.[0]).toMatchObject({
      status: 'cancelled',
      reason: '沙盒命令网络连接已关闭，本次联网确认已取消。',
    });

    // 2. User rejects a second network approval while bash is still running -> phase stays 'tool' until bash exits.
    const secondNet = engine.evaluateNetworkEgress({
      toolCallId: 'call-1-0',
      parameters: { command: 'python3 /workspace/test.py' },
      host: 'denied.example.test', targetKind: 'private', resolvedAddresses: ['10.0.0.1'],
      port: 443,
      protocol: 'https',
      method: 'CONNECT',
    }, invocation);
    await vi.waitFor(() => expect(lab.get(session.id).interactions?.[1]?.status).toBe('pending'));
    const secondItem = lab.get(session.id).interactions![1];
    lab.respondInteraction(session.id, secondItem.interactionId, { requestId: run.requestId, kind: 'confirmation', decision: 'reject' });
    expect(await secondNet).toMatchObject({ allowed: false, statusCode: 403 });
    expect(lab.get(session.id).active).toMatchObject({ phase: 'tool', toolName: 'bash' });
  } finally {
    releaseCommand();
  }
  await done;
  expect(lab.get(session.id)).toMatchObject({ lastResult: { status: 'succeeded' } });
  await lab.close();
  const restored = await SessionService.create(config, fake.runtime);
  clean.push(() => restored.close());
  expect(restored.get(session.id).recoveryWarning).toBeUndefined();
  expect(restored.get(session.id).interactions).toMatchObject([
    { status: 'cancelled', reason: '沙盒命令网络连接已关闭，本次联网确认已取消。', execution: 'not_started' },
    { status: 'rejected', execution: 'not_started', action: { payload: { targetKind: 'private', resolvedAddresses: ['10.0.0.1'] } } },
  ]);
});

it('managed browser network callStore deduplicates parallel once-approved connections within one tool call without leaking across calls', async () => {
  const { ApprovalEngine, SessionApprovalStore } = await import('../../src/pi/approval-engine.js');
  const reviewed: string[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const engine = new ApprovalEngine({
    mode: 'auto',
    store: new SessionApprovalStore(),
    authorize: () => {},
    reviewer: {
      review: async item => {
        reviewed.push(`${item.toolName}:${item.action.title}`);
        await new Promise(resolve => setTimeout(resolve, 15));
        return { ...item, status: 'approved', approvedScope: 'once', resolvedAt: new Date().toISOString() };
      },
    },
  });
  const invocation = {
    workspaceId: 'w1',
    sessionId: 's1',
    requestId: 'r1',
    seatId: 'seat1',
    origin: { kind: 'main' as const },
    authorize: () => {},
    record: (data: Record<string, unknown>) => { recorded.push(data); },
  };

  // Three concurrent HTTPS CONNECT requests to the exact same origin inside one browser_open call
  const firstCallStore = new SessionApprovalStore();
  const baseInput = {
    toolCallId: 'tc-open-1',
    toolName: 'browser_open',
    parameters: { url: 'https://www.baidu.com' },
    host: 'www.baidu.com',
    port: 443,
    protocol: 'https' as const,
    method: 'CONNECT',
    callStore: firstCallStore,
  };
  const results = await Promise.all([
    engine.evaluateNetworkEgress(baseInput, invocation),
    engine.evaluateNetworkEgress(baseInput, invocation),
    engine.evaluateNetworkEgress(baseInput, invocation),
  ]);
  expect(results.every(r => r.allowed && r.statusCode === 200)).toBe(true);
  expect(reviewed).toHaveLength(1);
  expect(recorded.filter(r => (r.policy as { ruleId?: string }).ruleId === 'tool_call.trust')).toHaveLength(2);

  // Next tool call gets a fresh callStore: since previous approval was 'once', it must prompt again
  const nextCallStore = new SessionApprovalStore();
  const nextRes = await engine.evaluateNetworkEgress({ ...baseInput, toolCallId: 'tc-click-2', callStore: nextCallStore }, invocation);
  expect(nextRes.allowed).toBe(true);
  expect(reviewed).toHaveLength(2);
});
