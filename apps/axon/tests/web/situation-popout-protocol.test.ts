import { afterEach, expect, test, vi } from 'vitest';
import { MapHost, type Peer, type Scene } from '../../src/web/situation/popout';
import { EditGate, matches, popupUrl, sameOwner, type Address } from '../../src/web/situation/popout-protocol';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('绑定区分工作区、草稿和任务，元数据刷新保留绑定', () => {
  const a = { readOnly: false, workspaceId: 'space', draftKey: 'a', task: { taskId: 'task' } };
  expect(sameOwner(a, { ...a, task: { ...a.task, refreshKey: '2' } })).toBe(true);
  expect(sameOwner(a, { ...a, draftKey: 'b' })).toBe(false);
  expect(sameOwner(a, { ...a, workspaceId: 'elsewhere' })).toBe(false);
  expect(sameOwner(a, { ...a, task: { taskId: 'other' } })).toBe(false);
  expect(new URL(popupUrl('key', '值班 & 调度'), 'https://example.test').searchParams.get('seatId')).toBe('值班 & 调度');
});

test('拒绝旧窗口、旧绑定及缺少序号的消息', () => {
  const address = { hostId: 'host', popupId: 'popup', bindingId: 'b' };
  const message = { ...address, type: 'focus', token: 1, selection: {} };
  expect(matches(message, address)).toBe(true);
  for (const key of Object.keys(address)) expect(matches({ ...message, [key]: 'old' }, address)).toBe(false);
  expect(matches({ ...message, token: undefined }, address)).toBe(false);
  expect(matches(null, address)).toBe(false);
});

test('确认过程中又有编辑时，旧确认无权丢弃新输入', () => {
  const gate = new EditGate();
  gate.edit(true, false);
  const dialog = { confirm: () => { gate.edit(true, false); return true; } } as Window;
  expect(gate.approve(dialog)).toBe(false);
});

function open() {
  vi.useFakeTimers();
  const host = new MapHost();
  const child = { opener: globalThis, closed: false, close: vi.fn(), focus: vi.fn() };
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('focus', vi.fn());
  vi.stubGlobal('open', vi.fn(() => child));
  vi.stubGlobal('confirm', vi.fn(() => true));
  const bus = { onmessage: vi.fn(), close: vi.fn(), postMessage: vi.fn() };
  vi.stubGlobal('BroadcastChannel', class { constructor() { return bus; } });
  const options = { identityKey: 'test', inChat: true, binding: { readOnly: false, sessionId: 'a' },
    restore: vi.fn(), action: vi.fn() };
  host.configure(options);
  host.open();
  const url = new URL(vi.mocked(window.open).mock.calls[0][0]!.toString(), 'https://example.test');
  const channel = url.searchParams.get('channel')!;
  const peer: Peer = { id: 'popup', gate: new EditGate(), current: () => undefined,
    receive: vi.fn(), freeze: vi.fn(), finish: vi.fn() };
  const connect = () => host.connect(child as unknown as Window, channel, 'test', peer);
  expect(connect()).toBe(true);
  const received = () => vi.mocked(peer.receive).mock.lastCall as [Scene, Address];
  return { host, peer, options, child, bus, received, connect };
}

test('加载超时后保留内嵌窗口，迟到握手失效', () => {
  const { host, peer, connect } = open();
  vi.advanceTimersByTime(16000);
  expect(connect()).toBe(false);
  host.ready(peer);
  expect(host.read().phase).toBe('inline');
});

test('快速切换丢弃旧绑定操作，乱序快照不会覆盖新视野', async () => {
  const { host, peer, options, bus, received } = open();
  host.ready(peer);
  const [old] = received();
  for (const sessionId of ['b', 'c']) {
    expect(host.prepare(false)).toBe(true);
    host.configure({ ...options, binding: { ...options.binding, sessionId } });
  }
  const [scene, address] = received();
  expect(scene.binding.sessionId).toBe('c');
  await expect(host.act(peer, old.bindingId, { kind: 'task' })).rejects.toThrow('连接已变化');
  expect(options.action).not.toHaveBeenCalled();
  for (const revision of [3, 2, 3]) bus.onmessage({ data: { ...address, type: 'snapshot', revision, snapshot: { camera: { zoom: revision } } } });
  host.dock();
  expect(options.restore).toHaveBeenCalledWith({ camera: { zoom: 3 } });
  expect(peer.finish).toHaveBeenCalledTimes(1);
  expect(host.read().phase).toBe('inline');
});

test('同步接收失败时保留副屏编辑，重试成功后只关闭一次', () => {
  const { host, peer, child, options } = open();
  host.ready(peer);
  peer.gate.edit(true, false);
  options.restore.mockImplementationOnce(() => { throw new Error('接收失败'); });
  expect(host.dock()).toBe(false);
  expect(host.read().phase).toBe('external');
  expect(peer.finish).not.toHaveBeenCalled();
  expect(child.close).not.toHaveBeenCalled();
  expect(peer.gate.dirty).toBe(true);
  expect(host.dock()).toBe(true);
  expect(host.dock()).toBe(false);
  expect(child.close).toHaveBeenCalledTimes(1);
  expect(peer.freeze).not.toHaveBeenCalledWith(true);
  vi.advanceTimersByTime(16000);
  expect(host.read().phase).toBe('inline');
});

test('主屏重载失联后支持重试与手动恢复，手动恢复后旧连接彻底失效', () => {
  vi.useFakeTimers();
  const saved = new Map<string, string>([['axon.map-popout.test', 'ch-reload']]);
  const bus = { onmessage: vi.fn(), close: vi.fn(), postMessage: vi.fn() };
  const confirm = vi.fn(() => false);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('confirm', confirm);
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => { saved.set(k, v); },
    removeItem: (k: string) => { saved.delete(k); },
  });
  vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'reload' }] });
  vi.stubGlobal('BroadcastChannel', class { constructor() { return bus; } });
  const restore = vi.fn();
  const host = new MapHost();
  host.configure({ identityKey: 'test', inChat: true, binding: { readOnly: false, sessionId: 'a' }, restore, action: vi.fn() });
  const detach = host.attach();
  try {
    expect(host.read().phase).toBe('reconnecting');
    host.retry();
    expect(bus.postMessage).toHaveBeenCalledWith({ type: 'reconnect' });
    host.recover();
    expect(host.read().phase).toBe('reconnecting');
    expect(restore).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    host.recover();
    expect(host.read().phase).toBe('inline');
    expect(restore).toHaveBeenCalledWith({});
    expect(saved.has('axon.map-popout.test')).toBe(false);
    const lateChild = { opener: globalThis, closed: false } as unknown as Window;
    const latePeer: Peer = { id: 'late', gate: new EditGate(), current: () => undefined, receive: vi.fn(), freeze: vi.fn(), finish: vi.fn() };
    expect(host.connect(lateChild, 'ch-reload', 'test', latePeer)).toBe(false);
  } finally {
    detach();
  }
});

test('主副屏同时刷新丢失内存快照时，按当前对话绑定重建现场', () => {
  vi.useFakeTimers();
  const saved = new Map<string, string>([['axon.map-popout.test', 'ch-both']]);
  const bus = { onmessage: vi.fn(), close: vi.fn(), postMessage: vi.fn() };
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => { saved.set(k, v); },
    removeItem: (k: string) => { saved.delete(k); },
  });
  vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'reload' }] });
  vi.stubGlobal('BroadcastChannel', class { constructor() { return bus; } });
  const host = new MapHost();
  host.configure({ identityKey: 'test', inChat: true, binding: { readOnly: false, sessionId: 's-now' }, restore: vi.fn(), action: vi.fn() });
  const detach = host.attach();
  try {
    const child = { opener: globalThis, closed: false, close: vi.fn(), focus: vi.fn() } as unknown as Window;
    const peer: Peer = { id: 'p2', gate: new EditGate(), current: () => undefined, receive: vi.fn(), freeze: vi.fn(), finish: vi.fn() };
    expect(host.connect(child, 'ch-both', 'test', peer)).toBe(true);
    expect(host.read().notice).toContain('两个窗口均已刷新');
    const [scene] = vi.mocked(peer.receive).mock.lastCall as [Scene, Address];
    expect(scene.binding.sessionId).toBe('s-now');
    host.ready(peer);
    expect(host.read().phase).toBe('external');
  } finally {
    detach();
  }
});

test('准备期合并多次定位指令，收回后立即将定位交还主屏内嵌面板，副屏收回在副屏确认', async () => {
  const { host, peer, child, bus } = open();
  const source = { href: '/situation', ref: { systemId: 'sys', objectType: 'road', objectId: 'r1' } };
  const annotation = { setId: 'set1', revision: 1 };
  expect(host.focus({ source })).toBe(true);
  expect(host.focus({ annotation })).toBe(true);
  host.ready(peer);
  expect(bus.postMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'focus',
    selection: { source, annotation },
  }));

  const popupConfirm = vi.fn(() => false);
  (child as unknown as { confirm: typeof window.confirm }).confirm = popupConfirm;
  peer.gate.edit(true, false);
  await host.act(peer, (vi.mocked(peer.receive).mock.lastCall as [Scene, Address])[0].bindingId, { kind: 'dock' });
  expect(popupConfirm).toHaveBeenCalledTimes(1);
  expect(host.read().phase).toBe('external');

  popupConfirm.mockReturnValueOnce(true);
  await host.act(peer, (vi.mocked(peer.receive).mock.lastCall as [Scene, Address])[0].bindingId, { kind: 'dock' });
  expect(host.read().phase).toBe('inline');
  expect(child.close).toHaveBeenCalledTimes(1);
  expect(window.focus).toHaveBeenCalledTimes(1);
  expect(host.focus({ source })).toBe(false);
});
