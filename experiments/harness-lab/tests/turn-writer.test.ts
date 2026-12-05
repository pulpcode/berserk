import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { LiveTurn } from '../src/pi/live-turn';
import type { EncodedTurnFrame } from '../src/pi/turn-frame';
import { TurnWriter } from '../src/server/turn-writer';
import { turnBufferBytes, turnBufferFrames } from '../src/contracts/turn-buffer';

class Sink extends EventEmitter {
  writable = false;
  destroyed = false;
  ended = false;
  writes: string[] = [];
  write(data:string) { this.writes.push(data); return this.writable; }
  end() { this.ended = true; }
  destroy() { this.destroyed = true; }
}
const frame = (data:string, settled=false) => ({data,bytes:Buffer.byteLength(data),settled});
it.each(['frames','bytes'])('accepts the exact %s boundary, then discards the queue on overflow', mode => {
  const sink=new Sink(), writer=new TurnWriter(sink,()=>true);
  writer.send(frame('in-flight'));
  if(mode==='frames') for(let i=0;i<turnBufferFrames;i++) writer.send(frame('a'));
  else writer.send(frame('a'.repeat(turnBufferBytes)));
  expect(mode==='frames'?writer.queuedFrames:writer.queuedBytes).toBe(mode==='frames'?4096:turnBufferBytes);
  expect(sink.destroyed).toBe(false);
  writer.send(frame('!'));
  expect(sink.destroyed).toBe(true);
  expect(writer.queuedBytes).toBe(0);
  expect(sink.listenerCount('drain')).toBe(0);
});
it('rechecks revoked access at drain, skips keepalive, and never sends the queued bytes', () => {
  let allowed=true;
  const sink=new Sink(), writer=new TurnWriter(sink,()=>allowed);
  writer.send(frame('first')); writer.send(frame('private')); writer.heartbeat();
  allowed=false; sink.writable=true; sink.emit('drain');
  expect(sink.writes).toEqual(['first']); expect(sink.destroyed).toBe(true);
});
it('ends after a backpressured terminal drains, preserving exact order', () => {
  const sink=new Sink(), writer=new TurnWriter(sink,()=>true);
  writer.send(frame('first')); writer.send(frame('second')); writer.send(frame('end',true));
  sink.emit('drain'); sink.emit('drain');
  expect(sink.writes).toEqual(['first','second','end']); expect(sink.ended).toBe(false);
  sink.emit('drain'); expect(sink.ended).toBe(true);
});
it.each([1,2])('calibrates a %i MiB budget on the same transient 20 × 64 KiB burst', mib => {
  const sink=new Sink(), writer=new TurnWriter(sink,()=>true,mib*1024*1024);
  writer.send(frame('x'.repeat(300*1024)));
  for(let i=0;i<20;i++) writer.send(frame('y'.repeat(64*1024)));
  expect(sink.destroyed).toBe(mib===1);
  if(mib===2) { sink.writable=true; sink.emit('drain'); expect(sink.writes).toHaveLength(21); }
});

it('shares one immutable encoding across all 32 observers', () => {
  const turn = new LiveTurn('session', 'request', '正文', null);
  const deliveries: EncodedTurnFrame[] = [];
  for (let index = 0; index < 32; index++) turn.observe((_frame, encoded) => deliveries.push(encoded));
  turn.finish('succeeded', () => {});
  expect(deliveries).toHaveLength(32);
  expect(new Set(deliveries).size).toBe(1);
  expect(deliveries[0].bytes).toBe(Buffer.byteLength(deliveries[0].data));
});
