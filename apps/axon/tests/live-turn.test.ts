import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { SessionSnapshot } from '../src/contracts/index.js';
import type { FullTurnCheckpoint, TurnFrame } from '../src/contracts/live-turn.js';
import { SessionService } from '../src/session/session-service.js';
import { LiveTurn } from '../src/pi/live-turn.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const remove of cleanup.splice(0).reverse()) await remove(); });

it('reads only emitted Pi prefixes, detaches observers independently and resolves a particular historical request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-live-turn-'));
  cleanup.push(() => rm(dir, {recursive: true, force: true}));
  const config = testConfig(dir);
  const runtime = await fakeRuntime(config, () => ({
    textChunks: (async function* () { yield '甲'; yield '乙'; yield '丙'; })(),
    blocks: [{type: 'thinking', thinking: 'HIDDEN', redacted: true, thinkingSignature: 'PRIVATE_SIGNATURE'}]
  }));
  const lab = await SessionService.create(config, runtime.runtime);
  cleanup.push(() => lab.close());
  const {id} = await lab.createSession();
  const accept = () => lab.start(id, '原问题', {}, undefined, undefined, undefined, {requestId: randomUUID(), claim: () => {}});
  const {requestId, run} = accept();
  const seen: TurnFrame[] = [];
  const checkpoints: FullTurnCheckpoint[] = [];
  const subscription = lab.observeTurn(id, requestId, undefined, frame => {
    seen.push(frame);
    if (frame.type === 'event' && frame.event.type === 'text.delta') checkpoints.push(lab.turnState(id, requestId));
  });
  let abandoned = 0;
  const other = lab.observeTurn(id, requestId, undefined, () => { abandoned++; });
  other.close(); other.close();
  expect(subscription.ready).toMatchObject({type: 'ready', sessionId: id, requestId, seq: 0});
  expect(() => lab.observeTurn(id, requestId, 'wrong-seat', () => {})).toThrow();
  expect(lab.turnState(id, requestId).snapshot.messages.map(message => message.text)).toEqual(['原问题']);
  await run(() => {});
  expect(runtime.calls).toHaveLength(1);
  expect(abandoned).toBe(0);
  expect(seen.map(event => event.seq)).toEqual(seen.map((_, i) => i + 1));
  expect(checkpoints.map(state => state.snapshot.messages.at(-1)?.text)).toEqual(['甲', '甲乙', '甲乙丙']);
  expect(checkpoints.map(state => state.seq)).toEqual(seen.filter(frame => frame.type === 'event' && frame.event.type === 'text.delta').map(frame => frame.seq));
  expect(JSON.stringify([seen, checkpoints])).not.toMatch(/HIDDEN|PRIVATE_SIGNATURE/);
  expect(seen.at(-1)).toMatchObject({type: 'settled', status: 'succeeded'});
  expect(lab.turnState(id, requestId)).toMatchObject({epoch: subscription.ready.epoch, seq: seen.at(-1)?.seq, status: 'succeeded'});

  const second = accept();
  try {
    const first = lab.turnState(id, requestId);
    expect(first.status).toBe('succeeded');
    expect(first.snapshot.active?.requestId).toBe(second.requestId);
    expect(first.snapshot.turns).toContainEqual(expect.objectContaining({requestId, status:'succeeded'}));
    expect(lab.observeTurn(id, requestId, undefined, () => {}).ready.type).toBe('settled');
    const absent = randomUUID();
    expect(() => lab.turnState(id, absent)).toThrow();
    expect(lab.turnState(id, absent, undefined, true)).toMatchObject({status: 'interrupted', snapshot: {active: {requestId: second.requestId}}});
  } finally {
    lab.cancel(id, second.requestId);
    await second.run(() => {});
  }
  expect(lab.turnState(id, second.requestId).status).toBe('cancelled');
});

it('bounds observers and freezes tool and queue updates for readers at a version', () => {
  const id = 'session', requestId = 'request';
  const turn = new LiveTurn(id, requestId, '问题', null);
  const base = {sessionId: id, requestId};
  const subscriptions = Array.from({length: 32}, () => turn.observe(() => {}));
  expect(() => turn.observe(() => {})).toThrow();
  subscriptions[0].close();
  expect(() => turn.observe(() => {})).not.toThrow();
  const history: SessionSnapshot = { approvalMode: 'auto',id, workspaceId: 'ws', title: '', updatedAt: '', active: null, lastResult: null, messages: []};
  turn.publish({...base, type: 'tool.started', toolCallId: 'tool', toolName: 'read'});
  turn.publish({...base, type: 'tool.updated', toolCallId: 'tool', toolName: 'read', text: '进度'});
  const during = turn.checkpoint(history);
  const queue = {requestId, revision: 2, available: true, items: []};
  turn.publish({...base, type:'input.queue', queue});
  queue.available = false;
  turn.publish({...base, type:'tool.completed', toolCallId:'tool', toolName:'read', text:'完成', isError:false});
  expect(during.seq).toBe(2);
  expect(during.snapshot.messages.at(-1)).toMatchObject({toolStatus:'running', text:'进度'});
  const after = turn.checkpoint(history);
  expect(after.seq).toBe(4);
  expect(after.snapshot.inputQueue?.available).toBe(true);
  expect(after.snapshot.messages.at(-1)).toMatchObject({toolStatus:'completed', text:'完成'});
});

it('reconnects to the latest business objects by identity and keeps previously returned checkpoints immutable', () => {
  const sessionId = 'session', requestId = 'request', workspaceId = 'workspace';
  const turn = new LiveTurn(sessionId, requestId, '问题', null);
  const base = {sessionId, requestId};
  const history: SessionSnapshot = { approvalMode: 'auto',id:sessionId, workspaceId, title: '', updatedAt: '', active: null, lastResult: null, messages: []};
  const interaction = {...base, workspaceId, schemaVersion: 1 as const, kind: 'question' as const, interactionId:'question',
    toolCallId:'ask', toolName:'ask_user', status:'pending' as const, questions:[], createdAt:''};
  turn.publish({...base, type:'interaction.updated', interaction});
  const child = {subagentId:'child', parentRequestId:requestId, toolCallId:'delegate', role:'researcher', description:'描述',
    task:'任务', status:'running' as const, startedAt:''};
  turn.publish({...base, type:'subagent.updated', subagent:child});
  const file = {...base, workspaceId, downloadId:'file', toolCallId:'output', path:'a.csv', name:'a.csv', size:10, hash:'abc', createdAt:''};
  turn.publish({...base, type:'files.output', file});
  const connectorRefs = [{connectorId:'source', revisionId:'revision', name:'数据源'}];
  turn.publish({...base, type:'input.connectors', connectorRefs});
  const before = turn.checkpoint(history);
  expect(before.snapshot.messages[0].connectorRefs).toEqual(connectorRefs);
  turn.publish({...base, type:'interaction.updated', interaction:{...interaction, status:'answered', answers:[]}});
  turn.publish({...base, type:'subagent.updated', subagent:{...child, status:'succeeded', result:'结果'}});
  turn.publish({...base, type:'files.output', file});
  const after = turn.checkpoint(history);
  expect(before.snapshot.interactions?.map(item=>item.status)).toEqual(['pending']);
  expect(before.snapshot.subagents?.map(item=>item.status)).toEqual(['running']);
  expect(after.snapshot.interactions?.map(item=>item.status)).toEqual(['answered']);
  expect(after.snapshot.subagents?.map(item=>item.status)).toEqual(['succeeded']);
  expect(after.snapshot.fileOutputs).toEqual([file]);
});

it('releases the occupied session and settles observers when an accepted host fails before native execution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-interrupted-turn-'));
  cleanup.push(() => rm(dir, {recursive: true, force: true}));
  const config = testConfig(dir);
  const runtime = await fakeRuntime(config, () => ({text:'完成'}));
  const lab = await SessionService.create(config, runtime.runtime);
  cleanup.push(() => lab.close());
  const {id} = await lab.createSession();
  const requestId = randomUUID();
  const first = lab.start(id, '第一轮', {}, undefined, undefined, undefined, {requestId, claim: () => {}});
  const seen: TurnFrame[] = [];
  lab.observeTurn(id, requestId, undefined, frame => seen.push(frame));
  const failure = vi.spyOn(SessionManager, 'inMemory').mockImplementationOnce(() => { throw new Error('setup failed'); });
  try { await expect(first.run(() => {})).rejects.toThrow('setup failed'); } finally { failure.mockRestore(); }
  expect(runtime.calls).toHaveLength(0);
  expect(lab.turnState(id, requestId)).toMatchObject({status:'interrupted', snapshot:{active:null}});
  expect(seen.at(-1)).toMatchObject({type:'settled', status:'interrupted'});
  await lab.start(id, '明确的新一轮').run(() => {});
  expect(runtime.calls).toHaveLength(1);
});

it('distinguishes approval from a failed operation in an active checkpoint after native tool persistence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-confirmed-turn-'));
  cleanup.push(() => rm(dir, {recursive: true, force: true}));
  const config = testConfig(dir, {hitlDemoEnabled:true});
  const runtime = await fakeRuntime(config, (_context, index) => index === 0
    ? {tools:[{name:'confirmation_demo', arguments:{content:'演示', fail:true}}]} : {text:'汇报失败'});
  const lab = await SessionService.create(config, runtime.runtime);
  cleanup.push(() => lab.close());
  const {id} = await lab.createSession();
  const requestId = randomUUID();
  const run = lab.start(id, '执行', {}, undefined, undefined, undefined, {requestId, claim: () => {}});
  const states: FullTurnCheckpoint[] = [];
  lab.observeTurn(id, requestId, undefined, frame => {
    if (frame.type === 'event' && frame.event.type === 'tool.evidence') states.push(lab.turnState(id, requestId));
  });
  const done = run.run(() => {});
  await vi.waitFor(() => expect(lab.turnState(id, requestId).snapshot.interactions?.at(-1)?.status).toBe('pending'));
  const pending = lab.turnState(id, requestId).snapshot.interactions!.at(-1)!;
  lab.respondInteraction(id, pending.interactionId, {requestId, kind:'confirmation', decision:'approve'});
  await done;
  expect(states).toHaveLength(1);
  expect(states[0].status).toBe('active');
  expect(states[0].snapshot.interactions).toMatchObject([{status:'approved', execution:'failed'}]);
});

it('serves scoped active and settled checkpoints without summary or branch scans, and falls back on ambiguous anchors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turn-range-'));
  cleanup.push(() => rm(dir,{recursive:true, force:true}));
  const config = testConfig(dir);
  const fake = await fakeRuntime(config, () => ({text:'完成'}));
  const lab = await SessionService.create(config, fake.runtime);
  cleanup.push(() => lab.close());
  const {id} = await lab.createSession();
  const leaf = lab.get(id).historyLeaf!;
  const start = () => lab.start(id, '测试', {}, undefined, undefined, undefined, {requestId:randomUUID(), claim() {}});
  const first = start();
  const record = lab['record'](id);
  const prove = () => {
    const branch = vi.spyOn(record.manager, 'getBranch');
    const summary = vi.spyOn(lab as unknown as {summary():unknown}, 'summary');
    try {
      const state = lab.turnState(id,first.requestId,undefined,true,leaf);
      expect(state.scope).toBe('turn');
      expect(branch).not.toHaveBeenCalled();
      expect(summary).not.toHaveBeenCalled();
      return state;
    } finally { branch.mockRestore(); summary.mockRestore(); }
  };
  prove();
  expect(lab.turnState(id,first.requestId,undefined,true,'stale').scope).toBe('full');
  record.prefix!.hasExternalAuthItems = true;
  expect(lab.turnState(id,first.requestId,undefined,true,leaf).scope).toBe('full');
  record.active!.liveTurn!.historyCompacted = true;
  expect(lab.turnState(id,first.requestId,undefined,true,leaf).scope).toBe('full');
  record.active!.liveTurn!.historyCompacted = false;
  await first.run();
  const terminal = prove();
  expect(terminal.scope === 'turn' && terminal.turn.messages.at(-1)?.text).toBe('完成');
  const next = start();
  expect(lab.turnState(id,first.requestId,undefined,true,leaf).scope).toBe('full');
  await next.run();
});

it('keeps the first title when the history prefix is calibrated after a successor starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turn-title-'));
  cleanup.push(() => rm(dir, {recursive: true, force: true}));
  const config = testConfig(dir);
  const fake = await fakeRuntime(config, () => ({text: '完成'}));
  const lab = await SessionService.create(config, fake.runtime);
  cleanup.push(() => lab.close());
  const {id} = await lab.createSession();
  const start = (text: string) => lab.start(id, text, {}, undefined, undefined, undefined, {requestId: randomUUID(), claim() {}});
  await start('首轮标题').run();
  const second = start('后继轮输入');
  const full = lab.turnState(id, second.requestId);
  const read = () => lab.turnState(id, second.requestId, undefined, true, full.snapshot.historyLeaf);
  expect(full.snapshot.title).toBe('首轮标题');
  expect(read()).toMatchObject({scope: 'turn', turn: {title: '首轮标题'}});
  await second.run();
  expect(read()).toMatchObject({scope: 'turn', turn: {title: '首轮标题'}});
});
