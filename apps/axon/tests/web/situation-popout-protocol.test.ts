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
  vi.stubGlobal('requestAnimationFrame', vi.fn());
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
  expect(host.read().phase).toBe('docking');
  host.inlineReady();
  expect(host.read().phase).toBe('inline');
});

test('收回时主屏加载失败会解除副屏冻结，保留编辑', () => {
  const { host, peer, child } = open();
  host.ready(peer);
  peer.gate.edit(true, false);
  host.dock();
  vi.advanceTimersByTime(16000);
  expect(host.read().phase).toBe('external');
  expect(peer.freeze).toHaveBeenLastCalledWith(false);
  expect(child.close).not.toHaveBeenCalled();
  expect(peer.gate.dirty).toBe(true);
});
