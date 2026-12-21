import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionService } from '../src/session/session-service.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BrowserChannel, type ConnectionRequest } from '../src/session/browser-channel.js';

const input: ConnectionRequest = { browserReadId: randomUUID(), binding: 'a'.repeat(64), site:'https://business.example:8443', phase: 'prepare' };
it('binds one claim to the prepared document and consumes it even after release', () => {
  const channel = new BrowserChannel(input.binding,input.site);
  const { ticket } = channel.exchange(input);
  const claim = { ...input, phase:'claim' as const, ticket };
  expect(() => channel.exchange({ ...claim, binding:'b'.repeat(64) })).toThrow();
  expect(() => channel.exchange({ ...claim, ticket: randomUUID() })).toThrow();
  expect(channel.exchange(claim).status).toBe('claimed');
  expect(() => channel.exchange(claim)).toThrow();
  expect(() => channel.exchange(input)).toThrow();
  expect(channel.exchange({ ...claim, phase:'check' }).status).toBe('claimed');
  expect(channel.exchange({ ...claim, phase:'release' }).status).toBe('closed');
  expect(() => channel.exchange({ ...claim, phase:'check' })).toThrow();
  expect(() => channel.exchange(claim)).toThrow();
});

it('rejects late approval after cancellation or expiry', () => {
  vi.useFakeTimers();
  try {
    for (const cancel of [true, false]) {
      const channel = new BrowserChannel(input.binding,input.site);
      const { ticket } = channel.exchange(input);
      if (cancel) channel.exchange({ ...input, ticket, phase:'release' });
      else vi.advanceTimersByTime(120001);
      expect(() => channel.exchange({ ...input, ticket, phase:'claim' })).toThrow();
    }
  } finally { vi.useRealTimers(); }
});

it('isolates the initiating actor and foreground turn, including cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'axon-channel-'));
  const config = testConfig(dir, { seatId: 'seat' });
  const fake = await fakeRuntime(config, () => ({ text: '完成' }));
  const lab = await SessionService.create(config, fake.runtime);
  try {
    const { id } = await lab.createSession();
    const turn = lab.start(id, '连接测试', { browserReadId: input.browserReadId }, 'seat', undefined, 'actor');
    const invoke = (data: ConnectionRequest) => lab.browserConnection(id, 'seat', 'actor', data);
    expect(() => lab.browserConnection(id, 'seat', 'other', input)).toThrow();
    expect(() => invoke({ ...input, browserReadId: randomUUID() })).toThrow();
    const { ticket } = invoke(input);
    expect(ticket).toBeTruthy();
    expect(() => invoke({ ...input, binding: 'b'.repeat(64) })).toThrow();
    expect(invoke({ ...input, phase: 'claim', ticket }).requestId).toBe(turn.requestId);
    lab.cancel(id, turn.requestId, 'seat');
    expect(() => invoke({ ...input, phase: 'check', ticket })).toThrow();
    await turn.run();
    expect(() => invoke(input)).toThrow();
  } finally {
    await lab.close();
    await rm(dir, { recursive:true, force:true });
  }
});

it('rejects a changed website even with the correct binding and ticket', () => {
  const channel = new BrowserChannel(input.binding, input.site);
  const { ticket } = channel.exchange(input);
  for (const site of ['https://other.example', 'https://sub.business.example:8443', 'https://business.example', 'http://business.example:8443']) {
    expect(() => channel.exchange({...input,phase:'claim',ticket,site})).toThrow();
  }
  channel.exchange({...input,phase:'claim',ticket});
  expect(() => channel.exchange({...input,phase:'check',ticket,site:'https://other.example'})).toThrow();
  expect(() => channel.exchange({...input,phase:'check',ticket,binding:'b'.repeat(64)})).toThrow();
  channel.exchange({...input,phase:'release',ticket});
  expect(() => channel.exchange({...input,phase:'check',ticket,ready:true})).toThrow();
});

it('accepts only canonical web origins distinct from the workbench', () => {
  for (const site of ['file:///tmp', 'chrome://settings', 'null', 'https://user@site.test',
    'https://site.test/path', 'https://site.test?x', 'https://axon.test', 'blob:https://site.test/id']) {
    expect(() => new BrowserChannel(input.binding,site,'https://axon.test')).toThrow();
  }
  expect(new BrowserChannel(input.binding,'http://intranet:8080').site).toBe('http://intranet:8080');
});

it.each(['deny','timeout'] as const)('consumes only a pending ticket on %s', phase => {
  const channel = new BrowserChannel(input.binding, input.site);
  const { ticket } = channel.exchange(input);
  expect(() => channel.exchange({...input,phase,ticket:randomUUID()})).toThrow();
  expect(channel.exchange({...input,phase,ticket}).status).toBe('closed');
  const next = new BrowserChannel('b'.repeat(64),input.site);
  const prepare = {...input,binding:'b'.repeat(64)};
  const fresh = next.exchange(prepare).ticket;
  expect(() => next.exchange({...prepare,phase:'claim',ticket})).toThrow();
  expect(() => channel.exchange({...input,phase:'claim',ticket})).toThrow();
  next.exchange({...prepare,phase:'claim',ticket:fresh});
  expect(() => next.exchange({...prepare,phase,ticket:fresh})).toThrow();
  expect(next.claimed).toBe(true);
});
