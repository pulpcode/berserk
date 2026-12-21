import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { BrowserRead } from '../src/pi/browser-read.js';
import { SessionService } from '../src/session/session-service.js';
import { createApp } from '../src/server/app.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const sample = {
  source: {title: '水情', host: 'water.test', capturedAt: new Date().toISOString()},
  scope: 'document', blocks: [{type: 'table', headers: ['站点'], rows: [['南桥']]}],
  coverage: {partial: false, reason: '', rowsRead: 1},
};

it.each(['messages', 'submissions'])('reads once through %s and limits access to that turn', async (path) => {
  const dir = await mkdtemp(join(tmpdir(), 'axon-browser-test-'));
  const config = testConfig(dir, {chatStreamReconnect: path === 'submissions'});
  const fake = await fakeRuntime(config, (_, i) => i < 2
    ? {tools: [{name: 'browser_read', arguments: {}}]} : {text: '读完了'});
  const lab = await SessionService.create(config, fake.runtime);
  const app = await createApp(lab);
  onTestFinished(async () => { await app.close(); await rm(dir, {recursive: true, force: true}); });
  const {id} = await lab.createSession();
  const other = await lab.createSession();
  const browserReadId = randomUUID();
  const base = '/api/sessions/' + id;
  const post = (payload: object = {}, session = id) => app.inject({
    method: 'POST', url: '/api/sessions/' + session + '/browser-read', payload: {browserReadId, ...payload},
  });
  expect((await post()).json()).toEqual({state:'waiting'});
  expect((await post({result:sample})).statusCode).toBe(409);
  const conflict = await app.inject({method: 'POST', url: base + '/' + path, payload: {
    text: '仅选文', quotes: [{source: {type: 'web', host: 'water.test'}, text: '南桥'}],
    browserReadId, ...(path === 'submissions' ? {submissionId: randomUUID()} : {}),
  }});
  expect(conflict.statusCode).toBe(403);
  expect(fake.calls).toHaveLength(0);
  const response = app.inject({method: 'POST', url: base + '/' + path, payload: {
    text: '读取最新水情', browserReadId, ...(path === 'submissions' ? {submissionId: randomUUID()} : {}),
  }}).then(r => r);
  await vi.waitFor(async () => expect((await post()).json()).toEqual({state:'read'}), {timeout: 4000});
  expect((await post({browserReadId:randomUUID()})).json()).toEqual({state:'waiting'});
  expect((await post({result:sample}, other.id)).statusCode).toBe(409);
  expect(() => lab.browserRead(id, config.seatId ?? 'test-seat', 'other-actor', {browserReadId, result:sample})).toThrow();
  expect((await post({result:{...sample, blocks:[]}})).statusCode).toBe(400);
  expect((await post({result:{...sample, url:'other'}})).statusCode).toBe(400);
  expect((await post({result:{...sample, blocks:[{type:'paragraph', text:'字'.repeat(11000)}], coverage:{...sample.coverage, rowsRead:0}}})).statusCode).toBe(400);
  expect((await post({result:sample})).json()).toEqual({state:'done'});
  expect((await post({result:sample})).statusCode).toBe(409);
  expect((await response).statusCode).toBe(path === 'messages' ? 200 : 202);
  await vi.waitFor(async () => expect((await app.inject(base)).payload).toContain('读完了'));
  expect(JSON.stringify(fake.calls)).not.toContain(browserReadId);
  expect(fake.calls[0].context.systemPrompt).toContain('用户已为本轮引用网页');
  expect(JSON.stringify(fake.calls[0].context)).not.toContain('南桥');
  expect(fake.calls[2].context.messages.filter(m => m.role === 'toolResult' && JSON.stringify(m).includes('南桥'))).toHaveLength(2);
  await vi.waitFor(async () => expect((await app.inject(base)).json().active).toBeNull());
  expect((await app.inject(base)).payload).not.toContain(browserReadId);
  const files = await readdir(dir, {recursive: true, withFileTypes: true});
  for (const file of files.filter(f => f.isFile())) {
    const stored = await readFile(join(file.parentPath, file.name));
    expect(stored.includes(browserReadId), file.name).toBe(false);
  }
  await lab.start(id,'你好').run();
  expect(fake.calls[3].context.systemPrompt).not.toContain('用户已为本轮引用网页');
  expect(fake.calls[3].context.tools?.some(tool => tool.name === 'browser_read')).toBe(false);
}, 15000);

it.each(['abort','timeout','unavailable'])('closes the pending request on %s', async kind => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const browserReadId = randomUUID();
    const reader = new BrowserRead(browserReadId, controller.signal);
    const call = reader.tool(() => {}).execute('id', {}, undefined, undefined, {} as never);
    expect(reader.exchange({browserReadId}).state).toBe('read');
    if (kind === 'abort') controller.abort();
    else if (kind === 'timeout') vi.advanceTimersByTime(16000);
    else reader.exchange({browserReadId, error: 'unavailable'});
    await expect(call).rejects.toThrow('网页读取失败');
    expect(reader.exchange({browserReadId}).state).toBe('done');
    expect(() => reader.exchange({browserReadId, result: sample})).toThrow();
  } finally { vi.useRealTimers(); }
});

it('only accepts requested sequential pages, caches each segment and rejects stale results', async () => {
  const browserReadId = randomUUID();
  const reader = new BrowserRead(browserReadId, new AbortController().signal);
  const read = (page: number) => reader.tool(() => {}).execute('id', {page}, undefined, undefined, {} as never);
  const send = (coverage: object) => reader.exchange({browserReadId, result:{...sample,coverage:{...sample.coverage,...coverage}}});
  await expect(read(2)).rejects.toThrow();
  const one = read(1);
  expect(() => send({partial:true,nextPage:3})).toThrow();
  expect(() => reader.exchange({browserReadId,result:{...sample,scope:'selection',coverage:{...sample.coverage,partial:true,nextPage:2}}})).toThrow();
  expect(send({partial:true,nextPage:2}).state).toBe('waiting');
  await expect(read(1)).resolves.toEqual(await one);
  const two = read(2);
  expect(reader.exchange({browserReadId})).toEqual({state:'read',page:2});
  expect(() => send({})).toThrow();
  expect(send({page:2,partial:true}).state).toBe('done');
  await expect(read(2)).resolves.toEqual(await two);
  await expect(read(3)).rejects.toThrow();
});

it('cannot read the old result after a timed out query',async()=>{
  const read=new BrowserRead(randomUUID(),new AbortController().signal);
  read.invalidate(true);
  await expect(read.tool(()=>{}).execute('read',{},undefined,undefined,{} as never)).rejects.toThrow('本轮暂停读取');
});
