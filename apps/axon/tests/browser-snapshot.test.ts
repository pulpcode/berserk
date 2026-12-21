import { expect, it, vi } from 'vitest';
import { BrowserSnapshot } from '../src/pi/browser-snapshot';

it('claims a scoped observation once and rejects stale, oversized and duplicate replies', async () => {
  const controller = new AbortController();
  const observer = new BrowserSnapshot(controller.signal);
  const check = vi.fn();
  const tool = observer.tool(check);
  const first = tool.execute('first',{scope:'g2'},undefined,undefined,{} as never);
  expect(observer.complete('old','s0')).toBe(false);
  const job = observer.take()!;
  expect(job.scope).toBe('g2');
  expect(observer.take()).toBeUndefined();
  expect(observer.complete(job.id,'界'.repeat(2049))).toBe(false);
  expect(observer.complete(job.id,'s1')).toBe(true);
  expect(observer.complete(job.id,'s2')).toBe(false);
  expect(await first).toMatchObject({content:[{type:'text',text:'s1'}]});
  expect(check).toHaveBeenCalledTimes(2);
  const second = tool.execute('second',{},undefined,undefined,{} as never);
  const next = observer.take()!;
  expect(next.id).not.toEqual(job.id);
  expect(observer.complete(job.id,'s1')).toBe(false);
  controller.abort();
  await expect(second).rejects.toThrow();
  expect(observer.complete(next.id,'late')).toBe(false);
});

it('fails closed after denial, expiry or loss of permission', async () => {
  vi.useFakeTimers();
  try {
    for (const reason of ['deny','timeout','lost']) {
      const observer = new BrowserSnapshot(new AbortController().signal);
      let valid = true;
      const tool = observer.tool(() => { if (!valid) throw Error('access revoked'); });
      const result = tool.execute('job',{},undefined,undefined,{} as never);
      const job = observer.take()!;
      if (reason === 'deny') observer.close();
      if (reason === 'timeout') vi.advanceTimersByTime(125001);
      if (reason === 'lost') {
        valid = false;
        observer.complete(job.id,'s1');
      }
      await expect(result).rejects.toThrow();
      expect(observer.waiting).toBe(false);
    }
  } finally { vi.useRealTimers(); }
});

it('rejects a late action result and further dispatch after the action deadline',async()=>{
  vi.useFakeTimers();
  try {
    const observer = new BrowserSnapshot(new AbortController().signal);
    const action = observer.request(undefined,undefined,{phase:'execute',token:'test'});
    const job = observer.take()!;
    vi.advanceTimersByTime(15001);
    await expect(action).rejects.toThrow('超时');
    expect(observer.complete(job.id,'late')).toBe(false);
    expect(observer.take()).toBeUndefined();
    await expect(observer.request(undefined,undefined,{phase:'execute',token:'test'})).rejects.toThrow('关闭');
  } finally { vi.useRealTimers(); }
});

it.each([
  ['deny','拒绝'], ['timeout','超时'], ['unavailable','扩展'], ['stopped','停止'],
] as const)('reports %s without reopening the current turn', async (reason, message) => {
  const observer = new BrowserSnapshot(new AbortController().signal);
  const result = observer.request();
  await expect(observer.request()).rejects.toThrow('正在处理');
  observer.close(reason);
  observer.close();
  await expect(result).rejects.toThrow(message);
  await expect(observer.request()).rejects.toThrow(message);
  expect(observer.take()).toBeUndefined();

  const next = new BrowserSnapshot(new AbortController().signal);
  const retry = next.request();
  expect(next.complete(next.take()!.id,'s1')).toBe(true);
  await expect(retry).resolves.toBe('s1');
});
