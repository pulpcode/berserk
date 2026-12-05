// Run from harness-lab with node --import tsx --expose-gc. Parent owns all HTTP readers.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

async function serve(slow) {
  const load = path => import(pathToFileURL(resolve(path)));
  const {testConfig, fakeRuntime} = await load('tests/pi/fake-runtime.ts');
  const {PiLab} = await load('src/pi/lab.ts');
  const {createApp} = await load('src/server/app.ts');
  const dir = await mkdtemp(join(tmpdir(), 'phase3-native-capacity-'));
  const config = testConfig(dir, {chatStreamReconnect: true});
  const started = Promise.withResolvers(), done = Promise.withResolvers();
  const provider = await fakeRuntime(config, () => ({textChunks: (async function* () {
    yield '开头'; started.resolve(); await done.promise; yield '最后一段';
  })()}));
  const lab = await PiLab.create(config, provider.runtime);
  const app = await createApp(lab);
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['x-slow-test']) reply.raw.cork();
  });
  try {
    const origin = await app.listen({host:'127.0.0.1', port:0});
    const {id} = await lab.createSession();
    const receipt = await app.inject({method:'POST',url:'/api/sessions/'+id+'/submissions',
      payload:{submissionId:randomUUID(),text:'内存测量'}});
    assert.equal(receipt.statusCode, 202);
    const {requestId} = receipt.json();
    await started.promise;
    const turn = lab.record(id).active.liveTurn;
    process.send({url:origin+'/api/sessions/'+id+'/requests/'+requestId+'/events'});
    const count = slow ? slow+1 : 32;
    const deadline = Date.now()+15000;
    while (turn.listeners.size !== count) {
      assert.ok(Date.now()<deadline, 'registration timed out');
      await sleep(5);
    }
    global.gc();
    const start = process.memoryUsage();
    const peak = {...start};
    const sample = () => {
      const current = process.memoryUsage();
      for(const key of Object.keys(peak)) peak[key] = Math.max(peak[key], current[key]);
    };
    const ids = {sessionId:id, requestId, toolName:'read', toolCallId:'burst'};
    turn.publish({...ids, type:'tool.started'});
    for (let n=0; n<83; n++) {
      turn.publish({...ids, type:'tool.updated', text:n+'x'.repeat(32768)});
      sample(); await sleep(2);
    }
    sample();
    const remaining = turn.listeners.size;
    assert.equal(remaining,count-slow);
    const clientsClosed = once(process,'message');
    done.resolve(); await clientsClosed;
    global.gc();
    process.send({start, peak, after:process.memoryUsage(), remaining});
  } finally {
    done.resolve(); await app.close(); await rm(dir,{recursive:true,force:true}); process.disconnect();
  }
}

async function measure(slow, iteration) {
  const proc = fork(new URL(import.meta.url),[String(slow)],{stdio:['ignore','ignore','inherit','ipc']});
  try {
    const [{url}] = await once(proc,'message');
    const result = once(proc,'message');
    const count = slow ? slow+1 : 32;
    const ends = await Promise.all(Array.from({length:count}, (_,i) => new Promise((resolve,reject) => {
      const onError = e => i<slow ? resolve(false) : reject(e);
      const req = get(url, {agent:false,headers:i<slow?{'x-slow-test':'1'}:{},signal:AbortSignal.timeout(30000)}, res => {
        let suffix='';
        res.setEncoding('utf8'); res.on('data',chunk=>{suffix=(suffix+chunk).slice(-600);});
        res.on('error',onError);res.on('end',()=>resolve(suffix.includes('"type":"settled"')));
      });
      req.on('error',onError);
    })));
    assert.equal(ends.filter(Boolean).length,count-slow);
    proc.send('closed');
    const [sample] = await result;
    console.log(JSON.stringify({iteration, slow, fast:count-slow, ...sample}));
    await once(proc,'exit');
  } finally { if(proc.connected) proc.kill(); }
}

if(process.send) await serve(Number(process.argv[2]));
else for(let i=1;i<=3;i++) for(const slow of [0,1,8,31]) await measure(slow,i);
