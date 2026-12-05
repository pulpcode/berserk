import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type { TurnFrame } from '../src/contracts/live-turn';
import { TurnWriter } from '../src/server/turn-writer';
import { PiLab } from '../src/pi/lab';
import { createApp } from '../src/server/app';
import { fakeRuntime, testConfig } from './pi/fake-runtime';

it.each(['frames','bytes','pause-1800','pause-3000'])('isolates a real subscriber under %s pressure', async mode => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-slow-observer-'));
  const config = testConfig(dir, {chatStreamReconnect:true});
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let generate!: () => void;
  const offline = new Promise<void>(resolve => { generate=resolve; });
  const offlineText = mode==='frames' ? '.'.repeat(4300) : '离线新增。';
  const overflows: Array<{frames:number; bytes:number; incoming:number}> = [];
  const send=TurnWriter.prototype.send;
  const measured=vi.spyOn(TurnWriter.prototype,'send').mockImplementation(function(this:TurnWriter, frame) {
    const frames=this.queuedFrames, bytes=this.queuedBytes;
    send.call(this,frame);
    if(frames && !this.queuedFrames) overflows.push({frames,bytes,incoming:frame.bytes});
  });
  const fake = await fakeRuntime(config, () => ({textChunks:(async function* () {
    yield '断线前。'; await offline;
    if(mode==='frames') {
      for(let i=0;i<4300;i++) { yield '.'; if(i%32===0) await sleep(1); }
    } else yield offlineText;
    await gate; yield '完成。';
  })()}));
  const lab = await PiLab.create(config, fake.runtime);
  const app = await createApp(lab);
  let unstall: (() => void) | undefined;
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['x-test-slow']) {
      reply.raw.cork();
      unstall = () => reply.raw.uncork();
    }
  });
  try {
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const session = await lab.createSession();
    const base = '/api/sessions/' + session.id;
    const admission = await app.inject({method:'POST',url:base+'/submissions',payload:{submissionId:randomUUID(),text:'验收'}});
    const requestId = admission.json().requestId;
    const path = origin + base + '/requests/' + requestId;
    const signal = AbortSignal.timeout(15_000);
    const observe = async (slow=false) => (await fetch(path+'/events', {signal,headers: slow ? {'x-test-slow':'1'} : {}})).text();
    const fast = observe();
    const slow = observe(true).catch(() => '');
    await expect.poll(() => !!unstall).toBe(true);
    const turn = lab['record'](session.id).active!.liveTurn!;
    await expect.poll(() => lab.turnState(session.id,requestId).snapshot.messages.at(-1)?.text).toBe('断线前。');
    const ids = {sessionId:session.id,requestId,toolCallId:'fixture',toolName:'read'};
    turn.publish({...ids,type:'tool.started'});
    // A legal single event larger than the old 256 KiB limit.
    turn.publish({...ids,type:'tool.completed',text:'X'.repeat(300*1024),isError:false});
    const count = mode === 'frames' ? 0 : mode === 'bytes' ? 35 : 20;
    for(let i=0;i<count;i++) {
      turn.publish({...ids,type:'tool.updated',text:'Y'.repeat(64*1024)});
      if(i%16===0) await sleep(2);
    }
    generate();
    const prefix = '断线前。'+offlineText;
    await expect.poll(() => lab.turnState(session.id,requestId).snapshot.messages.findLast(m=>m.role==='assistant')?.text).toBe(prefix);
    let resumed: Promise<string>;
    let calibratedPrefix = '';
    let calibratedSeq = -1;
    if (mode.startsWith('pause')) {
      await sleep(Number(mode.slice(6)));
      unstall!(); resumed=slow;
    } else {
      expect(await slow).toBe('');
      expect(overflows).toHaveLength(1);
      if(mode==='frames') expect(overflows[0].frames).toBe(4096);
      else expect(overflows[0].bytes + overflows[0].incoming).toBeGreaterThan(2*1024*1024);
      console.info('overflow',mode,overflows[0]);
      const response = await fetch(path+'/events',{signal});
      resumed=response.text();
      const state = await (await fetch(path+'/state?scope=turn&baseLeaf='+encodeURIComponent(session.historyLeaf ?? ''))).json();
      expect(state.scope).toBe('turn');
      calibratedPrefix = state.turn.messages.findLast((message: {role: string}) => message.role === 'assistant')?.text;
      calibratedSeq = state.seq;
      expect(calibratedPrefix).toBe(prefix);
    }
    release();
    const [fastFrames,slowFrames] = await Promise.all([fast,resumed]);
    const deltas = (data: string, after: number) => data.split('\n').filter(line => line.startsWith('data:'))
      .map(line => JSON.parse(line.slice(5)) as TurnFrame)
      .flatMap(frame => frame.seq > after && frame.type === 'event' && frame.event.type === 'text.delta' ? [frame.event.delta] : []).join('');
    // A subscriber can register after the first delta. Its handshake covers that prefix.
    const expected = prefix + '完成。';
    const fastText = deltas(fastFrames, -1);
    expect(expected).toBe((fastText.startsWith('断线前。') ? '' : '断线前。') + fastText);
    if (mode.startsWith('pause')) expect(deltas(slowFrames, -1)).toBe(fastText);
    else expect(calibratedPrefix + deltas(slowFrames, calibratedSeq)).toBe(expected);
    expect(fastFrames).toContain('X'.repeat(300*1024));
    expect(fastFrames).toContain('"type":"settled"');
    expect(slowFrames).toContain('"type":"settled"');
    expect(slowFrames).toContain('完成。');
    if(mode.startsWith('pause')) expect(slowFrames).toContain('X'.repeat(300*1024));
    expect(lab.get(session.id).messages.at(-1)?.text).toBe(prefix+'完成。');
    expect(fake.calls).toHaveLength(1);
  } finally {
    measured.mockRestore(); generate(); release(); unstall?.(); await app.close(); await rm(dir,{recursive:true,force:true});
  }
},20_000);
