import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionService } from '../src/session/session-service.js';
import { createApp } from '../src/server/app.js';
import { RequestError } from '../src/contracts/errors.js';
import { SubmissionReceipts } from '../src/server/submission-receipts.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
async function directory() {
  const dir = await mkdtemp(join(tmpdir(), 'chat-submissions-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function server(dir: string, enabled = true) {
  const config = testConfig(dir, { chatStreamReconnect: enabled, seatId: 'a', testSeats: [{id:'a',name:'甲'}, {id:'b',name:'乙'}] });
  const fake = await fakeRuntime(config, () => ({ text: '已完成', delayMs: 30 }));
  const lab = await SessionService.create(config, fake.runtime);
  const app = await createApp(lab);
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  cleanups.push(close);
  return { app, lab, fake, close };
}

it('admits once, rejects changed payload or busy sends, isolates seats, and drains original IDs after rollback', async () => {
  const dir = await directory();
  const first = await server(dir);
  expect((await first.app.inject('/api/info')).json().chatStreamReconnect).toBe(true);
  const sessionId = (await first.lab.createSession(undefined, 'a')).id;
  const url = `/api/test-seats/a/sessions/${sessionId}/submissions`;
  const submissionId = randomUUID();
  const post = (payload: object) => first.app.inject({ url, method: 'POST', payload });
  const payload = { text: '标题', submissionId };
  const [one, two] = await Promise.all([post(payload), post(payload)]);
  expect([one.statusCode, two.statusCode].sort()).toEqual([200,202]);
  const receipt = one.json();
  expect(receipt).toEqual({sessionId, submissionId, requestId: expect.any(String)});
  expect(two.json()).toEqual(receipt);
  expect((await post({...payload,text:'不同'})).json().error.code).toBe('SUBMISSION_CONFLICT');
  const busyId = randomUUID();
  expect((await post({...payload,submissionId:busyId})).json().error.code).toBe('SESSION_BUSY');
  expect((await first.app.inject(`${url}/${busyId}`)).statusCode).toBe(404);
  const base = url.replace(/submissions$/, `requests/${receipt.requestId}`);
  for (const read of [`${url}/${submissionId}`, `${base}/events`, `${base}/state`]) {
    expect((await first.app.inject(read.replace('/test-seats/a/', '/test-seats/b/'))).statusCode).toBe(404);
  }
  await vi.waitFor(() => expect(first.lab.get(sessionId, 'a').lastResult?.status).toBe('succeeded'));
  expect(first.fake.calls).toHaveLength(1);
  await first.close();
  const restored = await server(dir, false);
  expect((await restored.app.inject('/api/info')).json().chatStreamReconnect).toBe(false);
  expect((await restored.app.inject(`${url}/${submissionId}`)).json()).toEqual(receipt);
  expect((await restored.app.inject({url,method:'POST',payload})).json()).toEqual(receipt);
  expect((await restored.app.inject({url,method:'POST',payload:{...payload, submissionId:randomUUID()}})).statusCode).toBe(503);
  expect((await restored.app.inject(`${base}/state`)).json()).toMatchObject({ requestId: receipt.requestId, status:'succeeded' });
  const stream = await restored.app.inject(`${base}/events`);
  expect(stream.statusCode).toBe(200);
  expect(stream.body).toContain('"type":"settled"');
  expect(stream.body).not.toContain('已完成');
  expect(restored.fake.calls).toHaveLength(0);
});

it('keeps a committed claim discoverable across a crash before Pi starts, without executing it again', async () => {
  const dir = await directory();
  const first = await server(dir);
  const sessionId = (await first.lab.createSession(undefined, 'a')).id;
  const key = {seatId:'a', actorId:'seat:a', sessionId, submissionId:randomUUID()};
  const receipts = new SubmissionReceipts(dir);
  const payload = {text:'仅发送一次'};
  const {receipt} = receipts.admit(key,payload, admission => { admission.claim(); throw new Error('simulated interruption'); });
  receipts.close();
  await first.close();
  const next = await server(dir);
  const base = `/api/test-seats/a/sessions/${sessionId}`;
  expect((await next.app.inject({url:`${base}/submissions`, method:'POST', payload:{...payload,submissionId:key.submissionId}})).json()).toEqual(receipt);
  expect((await next.app.inject(`${base}/requests/${receipt.requestId}/state`)).json()).toMatchObject({status:'interrupted',requestId:receipt.requestId});
  expect(next.fake.calls).toHaveLength(0);
});

it('deduplicates atomic claims from two stores, hashes ordered selections, fails closed on a rejected write', async () => {
  const dir = await directory();
  const first = new SubmissionReceipts(dir), second = new SubmissionReceipts(dir);
  const key = {seatId:'a', actorId:'user:alice', sessionId:randomUUID(), submissionId:randomUUID()};
  const payload = {text:'private content', agents:[{name:'a',hash:'x'}, {name:'b',hash:'y'}]};
  const started = vi.fn();
  try {
    const raced = first.admit(key, payload, slower => {
      second.admit(key, {agents:payload.agents,text:payload.text}, faster => { faster.claim(); started(faster.requestId); });
      slower.claim();
      started(slower.requestId);
    });
    expect(started.mock.calls).toEqual([[raced.receipt.requestId]]);
    expect(raced.created).toBe(false);
    expect(() => first.admit(key,{...payload,agents:[...payload.agents].reverse()},started)).toThrow('其他内容');
    expect(first.get({...key,actorId:'user:bob'})).toBeUndefined();
    const rejectedKey = {...key,submissionId:randomUUID()};
    expect(() => first.admit(rejectedKey,payload, admission => {
      admission.claim();
      throw new RequestError('TASK_ARCHIVED', '当前任务已归档。', 409);
    })).toThrow('当前任务已归档');
    expect(() => second.admit(rejectedKey,payload,started)).toThrow('当前任务已归档');
    expect(() => second.get(rejectedKey)).toThrow('当前任务已归档');
    const db = new DatabaseSync(join(dir,'chat-submissions.sqlite'));
    try {
      expect(JSON.stringify(db.prepare('SELECT * FROM submissions').all())).not.toContain(payload.text);
      db.exec("CREATE TRIGGER fail_write BEFORE INSERT ON submissions BEGIN SELECT RAISE(ABORT,'failed write'); END");
      const newKey = {...key,submissionId:randomUUID()};
      expect(() => first.admit(newKey,payload, request => { request.claim(); started(request.requestId); })).toThrow('failed write');
      expect(first.get(newKey)).toBeUndefined();
      expect(started).toHaveBeenCalledTimes(1);
    } finally { db.close(); }
  } finally { first.close(); second.close(); }
});

it('preserves the live assistant and text block identities across Pi replay', async () => {
  const dir = await directory();
  const first = await server(dir);
  const id = (await first.lab.createSession(undefined,'a')).id;
  const request = first.lab.start(id, '展示结果', {}, 'a');
  let liveId = '', blockId = '';
  await request.run(event => {
    if (event.type === 'assistant.updated') {
      liveId = event.message.id;
      blockId = event.message.content?.find(b => b.type === 'text')?.id || blockId;
    }
  }, {blockDeltas:true});
  expect(liveId).toBe(request.requestId + ':assistant:0');
  expect(blockId).toBeTruthy();
  const settled = first.lab.get(id,'a').messages.find(m => m.role === 'assistant')!;
  expect(settled.id).not.toBe(liveId);
  expect(settled.presentationId).toBe(liveId);
  await first.close();
  const restored = await server(dir);
  const replay = restored.lab.get(id,'a').messages.find(m => m.presentationId === liveId);
  expect(replay?.id).toBe(settled.id);
  expect(replay?.content?.find(b => b.type === 'text')?.id).toBe(blockId);
});

it('keeps quote evidence separate from comments across both transports, retry and restart', async () => {
  const dir = await directory();
  const first = await server(dir);
  const id = (await first.lab.createSession(undefined, 'a')).id;
  const base = '/api/test-seats/a/sessions/' + id;
  const quotes = [
    { source: {type: 'file', path:'reports/demo.md'}, text:'  保留缩进\n  第二行', comment:'补充基准日期' },
    { source: {type: 'message', role:'assistant'}, text:'全区下降15%', comment:'说明统计范围' },
  ];
  const post = (path: string, payload: object) => first.app.inject({url: base + path, method:'POST', payload});
  const quoteAnchors = [{quote:1, block:0, start:0, end:quotes[0]!.text.length, digest:'0123456789abcdef'}];
  const payload = {submissionId: randomUUID(), text:'', quotes, quoteAnchors};
  const receipt = await post('/submissions', payload);
  expect(receipt.statusCode).toBe(202);
  expect((await post('/submissions', payload)).json()).toEqual(receipt.json());
  expect((await post('/submissions', {...payload, quoteAnchors:[{...quoteAnchors[0],start:1,end:1+quotes[0]!.text.length}]})).statusCode).toBe(409);
  await vi.waitFor(() => expect(first.lab.get(id,'a').lastResult?.status).toBe('succeeded'));
  const messages = first.fake.calls[0]!.context.messages;
  const evidence = JSON.stringify(messages.at(-2));
  const goal = JSON.stringify(messages.at(-1));
  expect(messages.map(m=>JSON.stringify(m)).join('')).not.toContain(quoteAnchors[0]!.digest);
  expect(evidence).toContain('全区下降15%');
  expect(evidence).not.toContain('说明统计范围');
  expect(goal).toContain('说明统计范围');
  expect(goal).not.toContain('全区下降15%');
  expect((await post('/messages', {text:'统一口径',quotes,quoteAnchors})).statusCode).toBe(200);
  expect((await post('/messages', {text:'后续问题'})).statusCode).toBe(200);
  await first.close();
  const restored = await server(dir);
  const users = restored.lab.get(id,'a').messages.filter(m=>m.role==='user');
  expect(users).toMatchObject([{text:'', selections:{quotes,quoteAnchors}}, {text:'统一口径', selections:{quotes,quoteAnchors}}, {text:'后续问题'}]);
  expect(users[2]?.selections?.quotes).toBeUndefined();
  expect(restored.lab.get(id,'a').title).toBe('补充基准日期');
  expect(restored.lab.list(undefined,'a')[0]?.title).toBe('补充基准日期');
});

it('rejects invalid sources, empty intents and oversized comments before admission', async () => {
  const first = await server(await directory());
  const id = (await first.lab.createSession(undefined,'a')).id;
  const quote = {text:'正文',source:{type:'file',path:'ok.txt'}};
  for (const route of ['messages','submissions']) {
    const bad = {quote:1, block:0, start:0, end:2, digest:'0123456789abcdef'};
    for (const quoteAnchors of [[bad,bad], [{...bad, start:-1}], [{...bad, quote:2}], [{...bad, permission:true}]]) {
      const body = {text:'查阅', quotes:[quote], quoteAnchors, ...(route==='submissions'?{submissionId:randomUUID()}:{})};
      expect((await first.app.inject({method:'POST',url:'/api/test-seats/a/sessions/'+id+'/'+route,payload:body})).statusCode).toBe(400);
    }
    for (const item of [quote, {...quote,comment:' '}, {...quote,comment:'长'.repeat(16000)},
      {...quote,comment:'检查',source:{type:'file',path:'../bad'}}, {...quote,comment:'检查',permission:true}]) {
      const payload = {text:'',quotes:[item],...(route==='submissions'?{submissionId:randomUUID()}:{})};
      const response = await first.app.inject({method:'POST',url:'/api/test-seats/a/sessions/'+id+'/'+route,payload});
      expect(response.statusCode).toBe(400);
    }
  }
  expect(first.fake.calls).toHaveLength(0);
});
