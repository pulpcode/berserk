// From harness-lab: node --import tsx --expose-gc /path/to/capacity.mjs > capacity.jsonl
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const load = path => import(pathToFileURL(resolve(path)));
const {TurnWriter} = await load('src/server/turn-writer.ts');
const {encodeTurnFrame} = await load('src/pi/turn-frame.ts');
const keys = ['rss', 'heapUsed', 'external', 'arrayBuffers'];
const memory = () => Object.fromEntries(keys.map(k => [k, process.memoryUsage()[k]]));
const base = {sessionId:'session',requestId:'request',epoch:'epoch'};

async function server(limit, slow) {
  const connections = new Set();
  const http = createServer((req, res) => {
    res.writeHead(200, {'Content-Type':'text/event-stream'}); res.flushHeaders();
    if (req.url === '/slow') res.cork();
    const writer = new TurnWriter(res, () => !res.destroyed, limit);
    const entry = {res, writer};
    connections.add(entry);
    res.once('close', () => { writer.close(); connections.delete(entry); });
  });
  http.listen(0, '127.0.0.1'); await once(http, 'listening');
  process.send(http.address().port);
  for (let cycle = 0; cycle < 2; cycle++) {
    await once(process,'message');
    global.gc(); const start = memory(); const peak = {...start};
    let queueBytes=0, queueFrames=0, writable=0;
    const sample = () => {
      const m = memory(); for (const k of keys) peak[k] = Math.max(peak[k], m[k]);
      for (const {writer,res} of connections) {
        queueBytes=Math.max(queueBytes,writer.queuedBytes);
        queueFrames=Math.max(queueFrames,writer.queuedFrames);
        writable=Math.max(writable,res.writableLength);
      }
    };
    for (let seq=1; seq<=83; seq++) {
      const event={sessionId:base.sessionId,requestId:base.requestId,type:'tool.updated',toolName:'read',toolCallId:'sample',text:seq+'x'.repeat(32768)};
      const frame=encodeTurnFrame({...base,seq,type:'event',event});
      for (const {writer} of connections) writer.send(frame);
      sample(); await sleep(2);
    }
    const settled=encodeTurnFrame({...base,seq:84,type:'settled',status:'succeeded'});
    for(const {writer} of connections) writer.send(settled);
    await sleep(40); sample();
    assert.equal(connections.size,0);
    global.gc(); const after=memory();
    process.send({cycle,limit,slow,start,peak,after,queueBytes,queueFrames,writable});
  }
  http.close(); process.disconnect();
}

async function run(limit, slow, iteration) {
  const proc=fork(new URL(import.meta.url),[String(limit),String(slow)],{stdio:['ignore','ignore','inherit','ipc']});
  const [port]=await once(proc,'message');
  try {
    for(let cycle=0;cycle<2;cycle++){
      const stats=once(proc,'message');
      const count=slow===0?32:slow+1;
      const ready=[];
      const done=Array.from({length:count},(_,i)=>new Promise((resolve,reject)=>{
        const gate=Promise.withResolvers(); ready.push(gate.promise);
        const request=get({port,host:'127.0.0.1',path:i<slow?'/slow':'/fast',agent:false},res=>{
          gate.resolve(); let end=false; let tail='';
          res.setEncoding('utf8');res.on('data',chunk=>{tail=(tail+chunk).slice(-300);end ||= tail.includes('"settled"');});
          res.on('error',e=>i<slow?resolve(false):reject(e));res.on('end',()=>resolve(end));
        });
        request.on('error',reject);
      }));
      await Promise.all(ready);proc.send('run');
      const [sample]=await stats;
      const ends=await Promise.all(done);
      assert.equal(ends.filter(Boolean).length,count-slow);
      console.log(JSON.stringify({iteration,fast:count-slow,...sample}));
    }
  } finally { if(proc.connected) proc.kill(); }
}
if(process.send) await server(Number(process.argv[2]),Number(process.argv[3]));
else for(let i=1;i<=3;i++) for(const limit of [1048576,2097152]) for(const slow of [0,1,8,31]) await run(limit,slow,i);
